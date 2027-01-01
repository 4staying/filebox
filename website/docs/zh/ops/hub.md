# Hub 配置与 HTTPS

Hub 是唯一需要被浏览器与 Agent 都可达的中心服务。生产环境务必在前面加 TLS 反代。

## 快速回顾

1. `./bin/hub --init-config` → 生成 `config/hub.json`，**打印一次** Agent token  
2. 反代终止 TLS，转发 WebSocket（见下方）  
3. Agent 的 Hub URL 使用 `https://filebox.example.com`  
4. `./bin/hub --update` 原地升级  

更完整的安装步骤见 [部署 Hub](/zh/guide/install-hub)。

## 配置字段

| 字段 | 含义 | 默认 |
|------|------|------|
| `listen_addr` | 监听地址 | `0.0.0.0:3000` |
| `agent_token_hash` | Agent token 的 bcrypt hash | 初始化时写入 |
| `users` | 登录账号 | 初始化时写入 |
| `ssh_hosts` | 可选，`~/.ssh/config` 主机条目列表（`"alias"` 或 `{"host": "alias", "remote_port": 28983}`），用于 Hub 主动建立 SSH 反向隧道（与直连 Agent 并存） | `[]` |

环境变量：`FILEBOX_DEV_MODE`、`FILEBOX_LISTEN_ADDR`、`FILEBOX_FRONTEND_DIR`、`FILEBOX_CONFIG_PATH`、`FILEBOX_TRUST_XFF`、`FILEBOX_QUIC_LISTEN_ADDR`（QUIC 默认**关闭**，设为 `on`/`true`/`1` 或显式监听地址才会启用）。

## SSH 反向隧道主机（可选）

当远端机器主动连接 Hub 延迟很高或不通，但 Hub → 远端 SSH（22 端口）很快时，只需在 `hub.json` 的 `ssh_hosts` 中填入 `~/.ssh/config` 里已存在的主机别名即可。无需切换模式，直连外连的 Agent 仍可同时正常工作：

```json
{
  "listen_addr": "127.0.0.1:3000",
  "agent_token_hash": "...",
  "users": [...],
  "ssh_hosts": [
    { "host": "my-cluster", "remote_port": 28983 }
  ]
}
```

远端 Agent（`agent.toml`）不用写 `hub`、`ws://`、`127.0.0.1` 或 `FILEBOX_ALLOW_INSECURE_HUB=1`：

```toml
ssh_tunnel_port = 28983 # 与上面 Hub 的 remote_port 保持一致
token = "..."
name = "Lab GPU"        # 仅用于网页侧边栏显示，随便起名，无需和 SSH 别名相同
```

> 如果 `~/.ssh/config` 里已经写好了 `RemoteForward`，`ssh_hosts` 里也可以简写为 `"my-cluster"`。

- 每个别名必须匹配 `~/.ssh/config`（或其 `Include` 文件）中明确定义的 `Host` 条目（拒绝 `Host *` 泛匹配）。主机地址、用户、端口、密钥、`ProxyJump` 和可选的 `RemoteForward` 均保留在 `~/.ssh/config` 中。
- **与 `listen_addr` 彻底解耦（无默认端口）**：必须通过 `{"host": "...", "remote_port": ...}` 显式指定远端端口，或在 `~/.ssh/config` 里写明 `RemoteForward`；两者都没有时仅告警并跳过该主机，绝不假设全局默认端口，也不绑定 Hub 的本地端口或 nginx 端口。
- 单机故障隔离：每台机器运行在独立任务中。配置缺失、别名非法/不存在、缺少 `ssh` 或远端不可达时，只会记录警告并跳过或重试该主机，绝不会拖累 Hub、其他 SSH 主机或直连 Agent。
- 默认使用 `BatchMode=yes`、`ConnectTimeout=15`、`ConnectionAttempts=1`、`ServerAliveInterval=15`、`ServerAliveCountMax=3`、`TCPKeepAlive=no`、`Compression=no`、`ForwardAgent=no`、`PermitLocalCommand=no`、`ControlMaster=no`、`ControlPath=none`、`ControlPersist=no`、`ExitOnForwardFailure=yes`，按 10s–60s 平缓随机退避（10s → 10–20s → 20–40s → 30–60s 无限重试，稳定 30s 重置为 10s），并在 Hub 退出超时时主动终止残留任务。

## HTTPS 与 WebSocket

Hub 进程本身是 HTTP。nginx 最小示例：

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    # 非 443 的 HTTPS 监听端口必须保留在 Host 中。
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_buffering off;
    proxy_cache off;
}
```

缺了 WebSocket 升级时，侧栏会看不到 Agent 或频繁断线。

开发本机可用 `FILEBOX_ALLOW_INSECURE_HUB=1` 让 Agent 连 `http://`；**不要**用于生产。

## 健康检查

```bash
curl -s https://filebox.example.com/api/health
```

UI：点击侧栏底部 **v3.x.x** 打开 About / Diagnostics（Hub status、uptime、Agents）。

![About / Diagnostics](/screenshots/07-health.png)

## 登录审计

侧栏 **Audit**：成功 / 失败 / 限流与登出记录在 Hub 旁 JSONL，约 2000 条滚动。不依赖当前选中的 Agent。

![Audit](/screenshots/12-audit.png)

## 更新

```bash
./bin/hub --update
```

## 第三方许可证

点击侧栏版本号打开 **About / Diagnostics** → **Open source licenses**，按包名或许可证筛选，展开查看捆绑的 Rust 与前端依赖完整许可证文本。

![第三方许可证](/screenshots/07b-about-licenses.png)
