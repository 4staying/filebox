# Agent 配置与更新

Agent 装在每台要浏览的机器上，主动出站连 Hub。安装步骤见 [部署 Agent](/zh/guide/install-agent)。

## 状态与配置

- 配置文件：`agent.toml`（`--init-config` 创建，权限 0600）。
- 状态目录默认在系统 data dir 下的 `filebox`（可用 `FILEBOX_AGENT_DATA_DIR`）。
- 根目录、钉选、合集经 UI 下发并持久化；坏的更新不会毁掉上一份好配置。
- 断线后永久重连，身份不变、不产生重复侧栏条目。
- 多实例必须使用不同的 `FILEBOX_AGENT_DATA_DIR`。

## 环境变量摘要

| 变量 | 含义 |
|------|------|
| `FILEBOX_AGENT_HUB` | Hub URL（`https://` / `wss://`） |
| `FILEBOX_AGENT_TOKEN` | Agent token |
| `FILEBOX_AGENT_NAME` | 侧栏显示名 |
| `FILEBOX_AGENT_DATA_DIR` | 状态目录 |
| `FILEBOX_AGENT_TRUSTED_PORTS` | Agent 本地的可信 Web 端口；覆盖 TOML `trusted_ports`，包括空值覆盖（全部拒绝）；重启后生效 |
| `FILEBOX_AGENT_PORT_FORWARD` | 设为 `off` / `false` / `0` 同时关闭 Web 端口转发和本机接线板，重启后生效 |
| `FILEBOX_ALLOW_INSECURE_HUB` | 允许明文 Hub（仅开发） |
| `FILEBOX_AGENT_SOFFICE` / `_DIR` | LibreOffice（可选） |
| `FILEBOX_AGENT_STATS_TTL_SECS` | sysinfo 缓存 TTL（默认 60） |
| `FILEBOX_AGENT_DIR_CACHE_RESTAT_COOLDOWN_MS` | 目录缓存 re-stat 冷却 |

Office 相关上限见 [Office 预览](./office)。

## 可信 Web 端口 {#trusted-web-ports}

Web 转发默认拒绝所有端口。在 Agent 机器的 `agent.toml` 中添加字符串配置：

```toml
trusted_ports = "3080,8888,9000-9010"
```

也可设置 `FILEBOX_AGENT_TRUSTED_PORTS="3080,8888,9000-9010"`。环境变量覆盖 TOML，包括空值；修改后需重启 Agent。语法为逗号分隔的十进制端口（1–65535）或包含两端的升序范围，允许空白。未设置或为空时拒绝所有端口；格式错误会阻止启动。不区分大小写的 `"all"` 允许所有回环端口，会记录警告且**不推荐**，请优先指定明确列表。不支持 TOML 数组。

策略仅保留在 Agent 本地，不向 Hub 公布。Agent 会无损拒绝不可信的转发更新，并拒绝打开不可信的隧道。已有转发仍保存在 `agent_state.json`；Ports 将其标记为 **Not trusted by agent**，禁用 Open，并展示 Agent 拒绝消息。不可信转发的代理请求返回 403。Hub 只能获取每个已配置转发的信任标记，无法获知允许的端口列表。请同时升级 Agent 和 Hub：旧 Agent 无法执行该策略，新 Hub 将缺失的信任标记视为不可信。

只转发可信应用：它们保留本地能力（包括写文件、执行代码），且与 Hub 共享来源，脚本可用当前登录用户身份调用 Filebox API。`FILEBOX_AGENT_PORT_FORWARD=off` 可完全关闭转发。UI 用法与 `keep_prefix` 见 [端口转发 Ports](/zh/features/ports)。

## 更新

```bash
./agent --update
```

校验校验和后原地替换。建议与 Hub、前端大版本一起升。

## 可选能力开关

| 能力 | 配置入口 |
|------|----------|
| Office 预览 | [Office 预览](./office) |
| 端口转发 Ports | [可信 Web 端口](#trusted-web-ports) · [端口转发用法](/zh/features/ports) |
| Transfer | 能力位 `temp_upload`；规则见 [Transfer](/zh/features/transfer) |

在 UI **Settings** 可确认连接状态与已启用 roots：

![Settings](/screenshots/11-settings.png)
