# Agent config & updates

Install an Agent on every host you want to browse; it dials out to the Hub. Install steps: [Install Agent](/guide/install-agent).

## State and config

- Config file: `agent.toml` (created by `--init-config`, mode 0600).
- State directory defaults under the system data dir as `filebox` (override with `FILEBOX_AGENT_DATA_DIR`).
- Roots, pins, and collections are pushed from the UI and persisted; bad updates do not wipe the last good config.
- After disconnects it reconnects indefinitely with a stable identity — no duplicate sidebar entries.
- Multiple instances must use different `FILEBOX_AGENT_DATA_DIR` values.

## Environment variables

| Variable | Meaning |
|----------|---------|
| `FILEBOX_AGENT_HUB` | Hub URL (`https://` / `wss://`) |
| `FILEBOX_AGENT_TOKEN` | Agent token |
| `FILEBOX_AGENT_NAME` | Sidebar display name |
| `FILEBOX_AGENT_DATA_DIR` | State directory |
| `FILEBOX_AGENT_TRUSTED_PORTS` | Agent-local trusted Web ports; overrides TOML `trusted_ports`, including an empty override (deny all); restart to apply |
| `FILEBOX_AGENT_PORT_FORWARD` | Set `off` / `false` / `0` to disable Web forwarding. Switchboard remains available. Restart to apply. |
| `FILEBOX_ALLOW_INSECURE_HUB` | Allow plaintext Hub (dev only) |
| `FILEBOX_AGENT_SOFFICE` / `_DIR` | LibreOffice (optional) |
| `FILEBOX_AGENT_STATS_TTL_SECS` | sysinfo cache TTL (default 60) |
| `FILEBOX_AGENT_DIR_CACHE_RESTAT_COOLDOWN_MS` | Directory cache re-stat cooldown |

Office-related limits: [Office preview](./office).

## Trusted Web ports

Web forwarding denies all ports by default. On the Agent machine, add a string to `agent.toml`:

```toml
trusted_ports = "3080,8888,9000-9010"
```

Or set `FILEBOX_AGENT_TRUSTED_PORTS="3080,8888,9000-9010"`. The environment overrides TOML, including an empty value. Restart the Agent after changes. Use comma-separated decimal ports (1–65535) or inclusive ascending ranges. Whitespace is accepted. TOML arrays are unsupported. An empty or absent value authorizes no Web ports.

**Before upgrading**, replace `all` and any combination covering ports 1–65535 with the ports you need. The Agent rejects full coverage and malformed values at startup, before connecting to the Hub.

The policy stays Agent-local and is never advertised to the Hub. The Agent rejects untrusted desired forwards without replacing the saved list and refuses untrusted tunnel opens. Already-saved forwards remain in `agent_state.json`; Ports marks them **Not trusted by agent**, disables Open, and displays Agent rejection messages. The proxy returns 403 for untrusted forwards. Only each configured forward's trust flag is reported, not the allowed ports. Upgrade Agent and Hub together: legacy Agents cannot enforce this setting, and a missing trust flag is treated as untrusted by current Hubs.

Only forward trusted apps: they retain their local powers (including writing files or executing code) and share the Hub origin, so their scripts can call Filebox APIs as the signed-in user. `FILEBOX_AGENT_PORT_FORWARD=off` disables forwarding entirely. See [Ports (Web forwarding)](/features/ports) for UI usage and `keep_prefix`.

## Updates

```bash
./agent --update
```

Verifies checksums and replaces in place. Prefer upgrading with Hub and frontend major versions together.

## Optional capability switches

| Capability | Where to configure |
|------------|--------------------|
| Office preview | [Office preview](./office) |
| Ports (Web forwarding) | [Trusted Web ports](#trusted-web-ports) · [Ports guide](/features/ports) |
| Transfer | Capability `temp_upload`; rules in [Transfer](/features/transfer) |

Confirm connection status and enabled roots in UI **Settings**:

![Settings](/screenshots/11-settings.png)
