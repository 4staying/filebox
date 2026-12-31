# Hub ↔ Agent 安全模型

Agent 主动连接 Hub。Hub 验证共享令牌，Agent 在本机执行路径、上传和端口限制。

## 1. 架构与信任边界

```text
浏览器 ──HTTPS──▶ [nginx] ──HTTP──▶ Hub ◀──WSS(出站)── Agent ──▶ 本地文件 + 系统信息
                    (TLS 终止)                     (TLS 由 Agent 发起)
```

- 连接方向永远是 **Agent 主动出站** 拨号 Hub（`/ws/agent`）。Agent 不需要公网
  IP、入站端口或端口映射；Hub 永不主动连接 Agent。
- Hub 自身是普通 HTTP（axum，无 TLS 监听）。生产部署假定由 nginx 之类的反代
  终止 TLS（见 `docs/local-debugging.md` 与仓库根 CLAUDE.md 的部署章节）。
  默认监听 `0.0.0.0:3000`，dev 模式默认 `127.0.0.1:3000`。
- 因此**端到端加密只覆盖「Agent ↔ nginx」段**；nginx ↔ Hub 之间默认是
  本机/内网明文。把 Hub 监听在非回环地址上时，必须自己用防火墙把它和
  nginx 隔开。

## 2. 传输安全（TLS）

| 环节 | 机制 | 代码位置 |
|---|---|---|
| TLS 客户端 | Agent 用 `tokio-tungstenite` 的 `rustls-tls-webpki-roots` feature，rustls 做 TLS，**内置 Mozilla 根证书集，不依赖 OS 证书库** | `crates/agent/Cargo.toml` |
| URL 强制 | 配置只接受 `https://` / `wss://`（`is_secure_hub_url`），`http://` / `ws://` 直接 FATAL 退出，除非显式设 `FILEBOX_ALLOW_INSECURE_HUB=1`（仅限本地开发，启动时打印警告） | `crates/agent/src/config.rs` |
| URL 转换 | `http(s)://hub` → `ws(s)://hub/ws/agent` | `crates/agent/src/connection.rs::build_ws_url` |
| 证书校验 | webpki-roots 校验服务端证书链，校验失败连接直接失败，无任何"跳过校验"开关（`FILEBOX_ALLOW_INSECURE_HUB` 只放开明文，不放宽证书） | 同上 |

要点：

- Agent 不做 mTLS、不用客户端证书。身份只靠第 3 节的共享 token。
- `FILEBOX_ALLOW_INSECURE_HUB=1` 时整条链路是明文，token 和文件内容都可被
  嗅探——这是开发逃生门，不是部署选项。

## 3. 身份认证（Agent Token）

### 凭据的存放

- **Agent 侧**：token 明文存在 `agent.toml`（或 `FILEBOX_AGENT_TOKEN` env），
  `--init-config` 写入时权限 0600。
- **Hub 侧**：`hub --init-config` 在 `hub.json` 中保存一个共享的
  `agent_token_hash`（bcrypt，成本 12）。令牌应控制在 72 字节以内。

### 握手时序（每步都有 10s 超时）

```text
Agent                                    Hub
  │  1. 建立 WSS（TLS + WS 升级）           │
  │  2. AgentMessage::Auth { token }  ───▶ │
  │                                        │ 3. bcrypt::verify(token)
  │  4. ◀─── HubMessage::AuthResult        │    失败 → AuthResult{success:false} 并断开
  │          { success: true, agent_id }   │    成功 → 分配临时 agent_id
  │  5. AgentMessage::Register {           │
  │        agent_id, name, resource_       │ 6. 注册进 agent_registry
  │        revision, roots, collections,   │    同 agent_id 已在线 → abort 旧连接（见 §5）
  │        capabilities, temp_root } ───▶ │    记录审计 agent_registered
  │  7. 进入主消息循环（心跳/请求/响应）      │
```

首条消息必须是文本格式的 `Auth`。验证成功后，Hub 等待 `Register` 才将 Agent
加入在线列表。业务阶段忽略重复的认证和注册消息，日志不记录原始令牌。

### 预认证限流

- `ws_rate_limiter`：**每 IP 300 次 / 30s**（`state.rs`）。TCP 升级成功即计数
  （不管是否发 Auth），成功认证后清零。
- 阈值放宽到 300 是为了容纳 NAT 后同 IP 的一群 Agent 在 Hub 重启后同时重连
  （见代码注释），但仍给未认证的暴力尝试一个硬上限。

## 4. 消息通道与消息级校验

- **控制通道（`/ws/agent`）**：JSON over WS（`serde(tag="type")` 标签化枚举，`message.rs`），加上二进制 `FileChunk` 帧快速通道（可选 zstd 压缩，`capabilities.binary_file_chunks`）。未知/无法解析的消息被忽略（debug 日志），不影响连接。
- **数据连接入口 `/ws/agent-data`** 接受 Agent 发起的出站 WebSocket。反向代理需转发 Upgrade、`X-Filebox-Agent` 和 `X-Filebox-Ticket`，请勿记录票据内容。下列两类请求共用升级地址，各自建立独立的 TCP 连接、票据表和并发限制。
  - Web Port Forwarding 继续使用原有的多路复用隧道（`tunnel_mux`），只连接本机回环，受 Agent 本地 `trusted_ports` 约束。
  - Sessions 的 `sm_` 一次性票据绑定当前 Agent 注册，等待建连上限为 15 秒。会话连接只接收会话协议请求，无需配置转发端口，也无法指定网络目的地。每次注册最多并行使用两条，空闲 45 秒后由 Hub 释放。控制队列拥堵时，新的会话建连请求直接返回忙。
  - Sessions 的请求上限为 64 KiB，单次响应上限为 16 MiB，分块传输，每次只在完整响应结束后复用连接。浏览器取消、传输超时或数据不完整时丢弃对应连接。Agent 重连或下线时，旧注册的所有会话连接和未使用票据失效。
  - 浏览器在 Sessions 请求中用 `X-Filebox-Registration` 携带当前注册编号。Hub 在选择连接池时核对编号，拒绝延迟到新注册的旧请求，返回 HTTP 409。未携带该字段的旧客户端继续按当前 Agent 路由。这个字段仅用于检测重连，鉴权和 CSRF 校验仍单独执行。
  - 独立连接仍共享 Agent 的上行带宽。Hub 根据同一注册等待中的文件块和该 Agent 近期实际下行流量，在会话请求中附带可选的 `foregroundBusy` 提示。Agent 同时按主连接和转发的发送量动态调节两条 Sessions 连接的合计速率。忙时缩小会话分页并分块让速，空闲后恢复。仅会话发送方等待，不在预览或转发路径上等待会话。该策略不保证固定的网络带宽份额。复测步骤见[共享链路压测](../scripts/session-wan/README.md)。
  - 会话历史来自 Agent 用户的原生 CLI 数据目录，独立于普通文件浏览的 roots。会话和附件由对应 provider 校验并只读访问。索引和设置保存在 Agent 的 `data_dir/session_manager/`。会话历史可能含有敏感对话，需按受信任的单用户入口部署。
- **消息大小上限**：Hub 收 Agent 消息 24 MiB（`MAX_AGENT_WS_MESSAGE_SIZE`），
  兼容滚动升级期间老 Agent 发 4 MiB 的 FileChunk，同时封死恶意大消息。
- **请求-响应关联（req_id）**：Agent 的每个响应都带 `req_id`。Hub 取回 pending
  响应时必须同时满足：① 该连接仍是该 agent_id 的当前连接
  （`is_current_connection`）；② pending 条目登记的 `agent_id` 和
  `connection_id` 与消息来源一致。不匹配 → 忽略并警告。这防止**旧连接或
  冒名连接**把响应塞给新连接/别人的请求。
- **下线竞态防护**：`unregister` 用 `same_channel()` 校验注册表里的 sender 与
  调用者是否是同一个 channel，否则不把状态打回 Offline——慢死的老连接不能
  把刚接上的新连接状态冲掉。
- **Token 重放/握手重放**：见 §3，握手后 Auth/Register 一律忽略。

## 5. 连接生命周期与冒充检测

- **同一 `agent_id` 重复注册**：Hub 允许替换（真实重连必须能工作），但会
  打印警告（旧连接是否 Online、距上次心跳多久），然后 `abort_notify.notify_one()`
  唤醒旧连接读循环使其干净退出（`tokio::select!` 的 abort 分支，见 `ws.rs`）。
  - 同一 Hub 的所有 Agent 共用一个令牌，令牌与 `agent_id` 不绑定。
    持有令牌的进程可以用相同的 `agent_id` 替换已有连接并接收发往该 ID 的请求。
- **断开清理**：连接退出时 `fail_pending_for_connection` 把所有挂在该
  连接的 pending 请求以"agent 断开"错误回复给前端；只有正常关闭（非
  abort）才广播 `agent_disconnected` SSE，避免重连轮换让 UI 状态闪动。

## 6. 双方信任模型（谁信谁什么）

这是整份文档最关键的部分——**信任是不对称的**：

| 方向 | 信任内容 | 被攻破的后果 |
|---|---|---|
| Hub → Agent（数据面） | Hub **信任 Agent 返回的文件/搜索/系统信息数据**。list/stat/chunk/search/stats 全部由 Agent 产生，Hub 只做中继和限流 | Agent 被攻破 = 可以返回任意内容（它本来就持有读权限）；但 Agent 拿不到 Hub 的会话、密码、token hash |
| Agent → Hub（控制面） | Agent **信任 Hub 下发的控制消息**：`ResourcesSetDesired`（roots/pins）、`CollectionsSetDesired`、`FsListRequest`、`FileReadRequest`、`WorkspaceSearchRequest`、`TempUpload` 等 | Hub 被攻破 = 可以指挥所有 Agent 读取其 root 内任意文件、篡改 roots/collections、往 temp 目录写文件 |
| Agent → Hub（身份面） | Agent 信任「持有有效 token 的 WSS 连接」就是 Hub。证书校验失败或 token 错误 → 连接失败，不产生任何副作用 | 一个伪造的"Hub"（能拿到合法 token 或用户被骗指向恶意地址）可以下发恶意 roots/搜索请求 |

推论：

1. **保护 Hub 的登录就是保护 Agent**。所有指挥 Agent 的 HTTP API
   （`/api/agents/*`、`/api/fs/*`、`/api/file/*`、`/api/agents/{id}/workspace-search`
   等）都在 session + CSRF 保护之下（HttpOnly/Secure/SameSite=Strict cookie、
   X-CSRF-Token 同步 token、登录 PoW、per-IP 登录限流，见 `auth.rs` / `pow.rs` /
   `routes.rs`）。
2. **Agent 侧防御纵深**（即使 Hub 被攻破，或 root 里混入恶意文件）：

   - **Roots 是动态 allowlist**：路径绝对或 `~` 相对，Agent 用自己 `$HOME`
     展开并拒绝逃逸；坏更新被拒绝时**保留最后一份好状态**（原子 apply，
     `resources.rs`）。
   - **路径安全 7 步**（`fs.rs::resolve_path`）：解析 root → join → 规范化 →
     `canonicalize()`（消解 symlink 与 `..`）→ 验证仍在 root 内 → 拒绝
     symlink 逃逸 → denylist → **只读打开**。任何一步失败都返回明确错误码，
     不区分"不存在"与"拒绝"交给上层判断。
   - **敏感文件 denylist**（`protocol/src/denylist.rs`）：`.git/`、`.ssh/`、
     `.gnupg/`、`.env*`、shell rc/history、云厂商凭据目录、私钥、`*.sqlite*`
     等默认拒绝；denied 条目可以显示"存在"但永远不可预览/读取。
   - **唯一写路径 = temp 上传文件夹**（`temp_store.rs`）：文件名必须是单个
     路径组件（`protocol/src/temp.rs` 校验：无 `/` `\` NUL `..`，≤255 字节），
     发布用 `hard_link`（原子、存在即失败，冲突自动 ` (2)` 后缀）、配额
     （单文件默认 20 MiB、目录默认 1 GiB，预留制记账）、`O_NOFOLLOW` 防
     symlink、0700 目录 0600 文件、清理永不跟随 symlink。除此之外 Agent
     没有任何写路径。
   - **Web Port Forwarding 本机回环白名单**（`trusted_ports.rs`）：仅拨号 `127.0.0.1` / `::1`，由 Agent 本地 `trusted_ports` / `FILEBOX_AGENT_TRUSTED_PORTS` 控制（默认空 = 全部拒绝，策略永不上报给 Hub）。
   - **Capabilities 门控**：`pinned_folders` / `collections` /
     `workspace_search` / `temp_upload` / `port_forward` / `tunnel_mux` /
     `binary_file_chunks` 等以 `Capabilities` 在 Register 时上报；Hub 对不
     支持的特性返回 `400 unsupported_feature`，不会硬推。
3. **"读"能力本身是产品功能**：任何持有登录会话的用户都能读已配置 root 内
   的非敏感文件。安全模型不防"合法用户读文件"，防的是路径逃逸、越权写、
   凭据泄漏。

## 7. 活性检测与资源边界（防僵死 / 防 DoS）

### 超时（双向）

| 常量 | 值 | 语义 |
|---|---|---|
| `CONNECT_TIMEOUT`（Agent） | 10s | TCP+TLS+WS 升级总上限，黑洞路由不挂死 |
| `AUTH_TIMEOUT`（Agent） | 10s | 等 `AuthResult` 的上限 |
| Hub 等首条 Auth / Register | 各 10s | 超时静默断开 |
| `NO_MESSAGE_TIMEOUT`（Agent） | 45s | 收不到任何消息（含 Ping）即重连；Hub 每 15s Ping |
| `NO_AGENT_MESSAGE_TIMEOUT`（Hub） | 90s | Agent 每 15s Heartbeat，90s = 6 次心跳静默即断开 |
| `WS_WRITE_TIMEOUT`（双向） | 10s | 写阻塞超 10s 断开，防半开 TCP 的 send buffer 卡死 |
| `STABLE_CONNECTION_THRESHOLD`（Agent） | 30s | 存活 ≥30s 的连接算"稳定"，断开后退避重置 1s |

### 退避与重连

- 1s 起、每次不稳定翻倍、上限 300s、加最多一半 base 的 jitter——防一群
  Agent 在 Hub 重启后同步重连（惊群）。
- 每次重连前尽量发干净的 `Close` 帧，让 Hub 立刻感知而不是等 TCP 超时。

### 并发 / 队列上限

- Hub：预认证 WS 300/30s/IP；raw 文件流信号量 96；temp 上传并发 4；
  每 Agent 资源更新串行锁；HTTP body 1 MiB。
- Agent：FS 32 worker / 256 inflight；目录列表 4/32；工作区搜索同时 1 个
  （9 min deadline）；temp 写队列 16；所有 FS 任务带 cancel 标志，连接断开
  即取消。

### 心跳

- Hub 每 15s 对所有在线 Agent 发 `Ping`；Agent 回 `Pong`；Agent 自己每 15s
  发 `Heartbeat`。两套心跳让任何一端的半开连接都能在分钟内被发现并重建。

## 8. 审计

在 Hub 日志中查看 `agent_auth_failed` 和 `agent_registered`（`ws/handshake.rs`
中的 `audit` 日志目标）。`GET /api/audit/logins` 提供浏览器登录审计，不能用于查询
Agent 注册记录。

## 9. 已知边界与威胁清单

| # | 现状 | 风险 | 缓解/说明 |
|---|---|---|---|
| 1 | 同一 Hub 共享一个 token | 持有者可冒充其他 agent_id | 按信任边界分开部署 Hub |
| 2 | token 明文存在于 Agent 机器 | Agent 机器被 root 拿下 = token 泄漏 | 0600 文件；token 与用户密码分离 |
| 3 | 静态 token，无轮换机制 | 长期有效，泄漏后难以吊销单台 | 轮换 = 改 hub.json 的 hash + 所有 Agent 配置，属运维动作 |
| 4 | 无 mTLS / 无客户端证书 | 无 per-agent 强身份 | 共享 token 是当前身份模型 |
| 5 | Hub 自身不终止 TLS | nginx↔Hub 段明文 | 反代与本机回环部署；生产把 Hub 绑回环地址或防火墙隔离 |
| 6 | `FILEBOX_ALLOW_INSECURE_HUB=1` | 明文链路，token/文件内容可嗅探 | 仅本地开发；生产不得设置 |
| 7 | Hub 信任 Agent 的文件数据 | Agent 返回什么前端看到什么 | 读权限本来就是 Agent 的；信任边界在 Agent 主机 |
| 8 | 无逐请求的 Hub→Agent 消息签名 | 仅 TLS 完整性保护 | 依赖 TLS 通道本身（webpki-roots 校验） |
| 9 | token 受 bcrypt 72 字节限制 | 超长 token 校验行为不直观 | 生成 token 时控制长度 ≤72 字节 |
| 10 | Web Port Forwarding（`/_fwd/`） | 转发应用共享 Hub origin 且可执行本地操作 | 仅回环连接 + Agent 本地 `trusted_ports` 默认全拒绝，只转发受信应用 |
