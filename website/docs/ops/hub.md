# Hub config & HTTPS

The Hub is the only central service both browsers and Agents must reach. Always put TLS termination in front in production.

## Quick recap

1. `./bin/hub --init-config` → writes `config/hub.json`, **prints the Agent token once**  
2. Reverse-proxy terminates TLS and forwards WebSockets (below)  
3. Agent Hub URL uses `https://filebox.example.com`  
4. `./bin/hub --update` upgrades in place  

Full install steps: [Install Hub](/guide/install-hub).

## Config fields

| Field | Meaning | Default |
|-------|---------|---------|
| `listen_addr` | Listen address | `0.0.0.0:3000` |
| `agent_token_hash` | bcrypt hash of the Agent token | set at init |
| `users` | Login accounts | set at init |
| `ssh_hosts` | Optional host aliases from `~/.ssh/config` for Hub-initiated SSH reverse tunnels (alongside direct outbound Agents) | `[]` |

Env vars: `FILEBOX_DEV_MODE`, `FILEBOX_LISTEN_ADDR`, `FILEBOX_FRONTEND_DIR`, `FILEBOX_CONFIG_PATH`, `FILEBOX_TRUST_XFF`, `FILEBOX_QUIC_LISTEN_ADDR` (QUIC is **off** by default; set to `on`/`true`/`1` or a socket address to opt in).

## SSH reverse-tunnel hosts (optional)

When a remote machine has slow or blocked outbound connectivity to the Hub while Hub → remote SSH (port 22) is fast, add only the host alias name(s) defined in `~/.ssh/config` to `ssh_hosts`. Direct outbound Agents keep connecting normally at the same time:

```json
{
  "listen_addr": "127.0.0.1:8983",
  "agent_token_hash": "...",
  "users": [...],
  "ssh_hosts": ["my-cluster"]
}
```

- Every alias must match an explicit `Host` entry in `~/.ssh/config` (or its `Include` files; catch-all `Host *` is rejected). Keep hostname, user, port, keys, `ProxyJump`, and optional `RemoteForward` in `~/.ssh/config`.
- Fault-isolated: each host runs in its own task. Missing configs, bad aliases, missing `ssh`, or unreachable machines only log warnings and skip/retry that single host — they never crash the Hub or affect other hosts or direct Agents.
- Existing `RemoteForward` entries are reused; otherwise the Hub passes `-R 127.0.0.1:<port>:<local_target>`. Config entries and `RemoteForward` are re-checked on reconnect so edits take effect automatically.
- Uses `BatchMode=yes`, `ConnectTimeout=15`, `ConnectionAttempts=1`, `ServerAliveInterval=15`, `ServerAliveCountMax=3`, `TCPKeepAlive=no`, `Compression=no`, `ForwardAgent=no`, `PermitLocalCommand=no`, `ControlMaster=no`, `ControlPath=none`, `ControlPersist=no`, and `ExitOnForwardFailure=yes`, with 1s–60s jittered backoff (reset after 30s stable uptime) and bounded shutdown abort.
- On the remote Agent, just set `ssh_tunnel_port = 8983` in `agent.toml` (or `FILEBOX_AGENT_SSH_TUNNEL_PORT=8983`). You can keep your original `hub = "https://..."` line unchanged — comment out `ssh_tunnel_port` to switch back to direct mode. Literal loopback connections (`127.0.0.1` / `[::1]`) do not require `FILEBOX_ALLOW_INSECURE_HUB=1`.

## HTTPS and WebSocket

The Hub process itself is HTTP. Minimal nginx:

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    # Preserve the port for HTTPS listeners other than 443.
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

Without WebSocket upgrade, Agents vanish from the sidebar or flap constantly.

For local development, `FILEBOX_ALLOW_INSECURE_HUB=1` lets Agents use `http://` — **never** in production.

## Health check

```bash
curl -s https://filebox.example.com/api/health
```

UI: click sidebar **v3.x.x** for About / Diagnostics (Hub status, uptime, Agents).

![About / Diagnostics](/screenshots/07-health.png)

## Login audit

Sidebar **Audit**: success / failure / rate-limit and logout events in a rolling JSONL next to the Hub (~2000 entries). Does not depend on the selected Agent.

![Audit](/screenshots/12-audit.png)

## Updates

```bash
./bin/hub --update
```

## Third-party licenses

Click the sidebar version for **About / Diagnostics** → **Open source licenses**. Filter by package name or license, then expand entries to read full license texts of bundled Rust and frontend dependencies.

![Third-party licenses](/screenshots/07b-about-licenses.png)
