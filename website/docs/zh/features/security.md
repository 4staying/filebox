# 安全与敏感文件

Filebox 的浏览操作只读，路径限定在已配置的目录内，默认拒绝读取敏感文件。Transfer 只写入专用临时目录。Web 转发和本机接线板都限定在 Agent 的回环地址上。

![侧栏能力入口](/screenshots/00-sidebar-overview.png)

## 只读协议

浏览路径没有写 / 删 / 重命名 / 任意 exec 消息。

| 例外 | 作用域 | 防护 |
|------|--------|------|
| **Transfer** | 仅 Agent 专用 scratch 目录 | 配额、禁覆盖、不作为普通 root |
| **Web 转发** | Agent 回环地址（`127.0.0.1` / `::1`）上的 Web 应用 | Agent 在本机校验 `trusted_ports`。默认不授权任何 Web 端口。`FILEBOX_AGENT_PORT_FORWARD=off` 只关闭 Web 转发。 |
| **Switchboard 接线板** | 仅 Agent 本机的回环连接 | Agent 禁止获准 Web 转发的端口用作出口或目标，关闭 Web 转发后仍校验。Hub 只传递设置和状态。 |

## 敏感文件默认拒绝（节选）

即使根目录已授权，匹配项仍不可读：

```text
.git/  .ssh/  .gnupg/  .aws/  .kube/
.env*  *.pem  *.key  id_*  credentials*.json  *.sqlite*
```

以及 shell history 等常见凭证位置。具体规则以当前版本实现为准。

## 路径牢笼

浏览严格限制在已添加的 root 内；`..`、符号链接逃逸等会被挡住。

## 认证与信任

- 用户登录在 Hub（PoW + 会话 cookie + CSRF）。
- 每台机器用独立 Agent token（Hub 只存 hash）。
- Agent 出站连 Hub；目标机无需入站。
- 生产环境务必 HTTPS，保护 token 与会话。
- 登录事件见侧栏 **Audit**。

![登录审计](/screenshots/12-audit.png)

## 架构向说明

更底层的 Hub↔Agent 信任边界、token、限流等见仓库内开发文档
[`docs/hub-agent-security-model.md`](https://github.com/4staying/filebox/blob/main/docs/hub-agent-security-model.md)（中文）。

## Web 端口转发（`Ports`）

Web 端口转发允许已登录用户通过 `/_fwd/<agent>/<port>/` 访问 Agent 本机的 Web 服务：

- **默认全拒绝**：端口必须在 Agent 本地通过 `trusted_ports` / `FILEBOX_AGENT_TRUSTED_PORTS` 显式放行（白名单策略永不上报给 Hub）。
- **仅限回环**：Agent 只连接 `127.0.0.1` / `::1`，不会代理内网其他主机或任意 TCP 协议。
- **仅转发可信应用**：被转发服务保留其本地能力（如 Jupyter 可写文件、执行代码），且与 Hub 同源（页面脚本可以当前登录用户身份调用 Filebox API）。详见 [端口转发 Ports](/zh/features/ports) 与 [可信 Web 端口](/zh/ops/agent#trusted-web-ports)。
