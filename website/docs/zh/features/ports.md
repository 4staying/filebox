# 端口管理 Ports

**Web forwarding** 用于通过 Hub 打开 Agent 上的网页。**[Switchboard 接线板](#switchboard)** 为运行在 Agent 本机的客户端提供固定地址。

在侧栏选中 Agent 后进入 **Ports**，可直接通过 Hub 在 `/_fwd/<agent>/<port>/` 打开该机器本机回环（`127.0.0.1` / `::1`）上的 Web 服务（如 Jupyter、TensorBoard、Marimo、内部看板等），无需 SSH 隧道、VPN 或给目标机开入站防火墙端口。

流量经 Agent 与 Hub 之间的多路复用 WebSocket 数据隧道传输，支持普通 HTTP、流式响应（SSE）、WebSocket、浏览器侧流式压缩以及 URL / Cookie 自动改写。

Web 转发默认仅使用 WSS。如需在生产环境为 Hub 按需启用原生 QUIC 并与 WSS 并存，请设置 `FILEBOX_QUIC_LISTEN_ADDR` 为 `on` / `true` / `1`（绑定 HTTP 监听 IP 的 UDP 443）或显式监听地址（例如 `127.0.0.1:8443`）；未设、空值、`off`、`false` 或 `0` 均保持关闭。

![端口转发界面与已配置的可信本机端口](/screenshots/05-ports.png)

## 1. 在 Agent 本地配置可信端口白名单

Web 端口转发**默认拒绝所有端口**。在界面中添加或打开端口前，先在 Agent 机器上显式允许可信端口：

- 在 `agent.toml` 中配置：
  ```toml
  trusted_ports = "3080,8888,9000-9010"
  ```
- 或使用环境变量（覆盖 `agent.toml`，空值即全部拒绝）：
  ```bash
  export FILEBOX_AGENT_TRUSTED_PORTS="3080,8888,9000-9010"
  ```

修改后需重启 Agent 生效。支持逗号分隔的十进制端口（`1`–`65535`）及包含两端的升序区间。配置为 `all` 或合计覆盖全部端口时，Agent 拒绝启动。

- 白名单策略仅保留在 **Agent 本地**，绝不向 Hub 暴露允许的端口列表。
- 已保存但不在 `trusted_ports` 内的转发会保留在 `agent_state.json` 中，界面标记为 **Not trusted by agent**，禁用打开且代理返回 `403`。
- 若要在某台 Agent 上彻底关闭端口转发，可设置 `FILEBOX_AGENT_PORT_FORWARD=off`（或在 `agent.toml` 中设 `port_forward = false`）并重启。

详见 [Agent 配置与更新 · 可信 Web 端口](/zh/ops/agent#trusted-web-ports)。

## 2. 添加并打开转发应用

1. 在侧栏选择目标 Agent，进入 **Ports**。
2. 填写本机 **Port** 和可选的 **Name**。在 **Web mode** 选择默认的 **Standard** 或 **Compatibility (SPA)**，然后点击 **Add port**。
3. 已有端口可以在 **Open** 旁切换模式。**Open** 和 **Copy link** 都使用当前选择的地址。
4. Agent 离线时做的修改会自动合并，待重连后自动同步生效。

### 应用自带固定路径前缀（`keep_prefix`）

大多数 Web 应用无需修改 base path 即可直接打开——默认情况下 Hub 转发前会剥离 `/_fwd/<agent>/<port>/` 前缀并自动改写响应中的 URL 与 Cookie。

若应用本身已配置为挂载在固定前缀下：

1. 添加端口时展开 **Advanced**（或在已有条目上切换），开启 **App uses this base path**。
2. 将界面展示的 `/_fwd/<agent>/<port>/` 前缀复制到该应用的 base path 配置中。
3. 开启 `keep_prefix` 后，Hub 会在转发到上游的 HTTP 与 WebSocket 路径中保留该前缀。

### 单页应用兼容模式（SPA mode）

如果网页已加载但显示 `Not Found`，可能是前端路由把转发前缀当成了应用路径。对于默认部署在 `/` 的单页应用（例如 HAPI），选择 **Compatibility (SPA)** 后重新点击 **Open**。选择按 Agent 和端口保存在当前浏览器中。如果选择器显示 **App base path**，需要先关闭 **App uses this base path** 才能切换。该基础路径设置会影响使用这个端口的所有人。

兼容模式把应用首页放在同源 iframe 中。应用能读取自己的路径，浏览器地址栏则保留 `/_fwd/<agent>/<port>/__filebox_spa/` 前缀。**复制链接**会包含兼容模式前缀，已有书签需重新复制。刷新深链接时，Hub 会重新加载应用首页并恢复前端路由。**复制基础路径**仍返回原始转发前缀。

以下为 Chrome 中用最小示例验证过的路由组合，测试覆盖站内链接点击、前进、后退和深链接刷新。

| 路由方式 | 已验证的路由库 |
| --- | --- |
| 路径 (`/items/42?tab=a`) | Angular Router、React Router、Vue Router、TanStack Router、Solid Router、Preact Router、Wouter、Navigo、page.js |
| 哈希 (`/#/items/42?tab=a`) | Angular Router、React Router、Vue Router、svelte-spa-router |

依赖服务端按路径渲染、需要顶层窗口或禁止嵌入的应用请用普通模式。Filebox 会保留上游的嵌入限制。两种模式都禁止转发应用注册 Service Worker，需要离线访问或后台推送时请使用应用自己的独立地址。

### 只有刷新后才看到新消息

若普通请求成功，但浏览器网络面板中的 `EventSource` 请求一直为 0 字节并反复重连，请检查反向代理的响应缓冲。正常的 SSE 连接会保持打开，且能在 **EventStream** 中持续看到事件。分享截图时请遮住查询参数中的令牌。

在 Nginx 或 OpenResty 转发 `/_fwd/` 的现有 `location` 中设置 `proxy_http_version 1.1;`、`proxy_buffering off;` 和 `proxy_cache off;`，保留原有的 Host 和 WebSocket 设置。若经过多层代理，请逐层检查。参见 [Nginx 示例](/zh/guide/install-hub#nginx-示例)。

### 本机 Host 校验兼容

Hub 会向上游服务呈现回环 `Host` / `Origin` / `Referer`，因此开启了严格 localhost 校验的应用（如 Jupyter 或本地 Web API）可直接正常工作。若 Hub 部署在非 443 端口的反向代理后，请在反代配置中保留 `Host $http_host`（见 [Hub 配置与 HTTPS](/zh/ops/hub)）。

## Web 转发的安全边界

- **仅限回环**：Agent 只连接本机 `127.0.0.1`（回退 `::1`）上已配置且在本地白名单内的端口，不提供任意 TCP 或内网主机代理。
- **非只读能力**：被转发的 Web 应用保留它在目标机上原有的本地能力（例如 Jupyter 可以写文件、执行代码）。端口转发**不是** Filebox 的文件写入接口。
- **共享 Hub 同源**：被转发页面与 Hub 同源，其前端脚本可以以当前登录用户身份调用 Filebox API。**请仅转发你完全信任的应用。**
- 登出、会话过期、转发被删除或 Agent 断线时，活跃的转发连接与 WebSocket 会自动关闭。

## Switchboard 接线板 {#switchboard}

选中在线的 Agent，打开 **Ports → Switchboard**。设为 `port_forward = false` 时，**Ports** 会直接打开接线板。请更新 Agent 以启用本机校验，并在更新 Hub 后刷新页面。

1. 在 **Fixed port** 填写固定端口，留空可自动选择空闲端口。**Target port** 可稍后填写。点击 **Reserve outlet** 保留出口，点击 **Add outlet** 可继续添加。
2. 在这台机器的脚本或客户端里使用复制的地址，例如 `127.0.0.1:12480`。输入新目标端口或点击快捷目标即可切换服务。多个出口可接到同一个目标。
3. **Check target** 发起一次本机 TCP 连接测试。面板显示最近一次连接结果、各出口的会话数和收发流量。统计在重启后清零。
4. **Disconnect** 断开接线并继续占用端口。切换或断开只影响新连接。**Release** 会关闭该出口的全部会话并释放端口。

需要修改已有出口时，点击 **Fixed outlet** 旁的 **Edit port**，输入新端口并点击 **Save**。原有连接继续工作，新连接请使用新地址。如果新端口不可用或保存失败，原地址仍可使用。

固定出口和目标端口都必须避开 `trusted_ports`，关闭 Web 转发后也一样。例如配置为 `"8888,9000-9010"` 时，`9005` 既不能当出口，也不能当目标。`trusted_ports = ""` 表示没有端口获准 Web 转发，接线板仍可用。白名单只在 Agent 本机校验。接线板不使用 Web 转发记录生成快捷按钮，撤销授权后保留的记录也不会占用端口。出口之间不能互接或自连。

Agent 在 `127.0.0.1` 监听，连接本机目标时先尝试 `127.0.0.1`，再尝试 `::1`。同机的其他本地客户端也能访问这些地址。Hub 只传递配置和状态，登出或 Hub 断线后本机接线仍有效。

接线状态随其他设置保存在 `<data_dir>/agent_state.json`。没有接线记录时，接线板从空白开始。Agent 重启时先校验两端，再恢复监听。端口被占用时会按原地址重试。冲突的接线保持停用。若仅出口冲突，可修改出口端口。若目标冲突，可释放出口并重新接线。其他合法接线不受影响。
