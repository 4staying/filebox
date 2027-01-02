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
| `ssh_hosts` | Optional `~/.ssh/config` host entries for Hub-initiated SSH reverse tunnels (`{"host": "alias", "remote_socket": "/abs/path.sock"}`, `{"host": "alias", "remote_port": 28983}`, or `"alias"` when `RemoteForward` is set in `~/.ssh/config`) | `[]` |

Env vars: `FILEBOX_DEV_MODE`, `FILEBOX_LISTEN_ADDR`, `FILEBOX_FRONTEND_DIR`, `FILEBOX_CONFIG_PATH`, `FILEBOX_TRUST_XFF`, `FILEBOX_QUIC_LISTEN_ADDR` (QUIC is **off** by default; set to `on`/`true`/`1` or a socket address to opt in).

## SSH reverse-tunnel hosts (optional)

When a remote machine has slow or blocked outbound connectivity to the Hub while Hub → remote SSH (port 22) is fast, add only the host alias name(s) defined in `~/.ssh/config` to `ssh_hosts`. Direct outbound Agents keep connecting normally at the same time:

```json
{
  "listen_addr": "127.0.0.1:3000",
  "agent_token_hash": "...",
  "users": [...],
  "ssh_hosts": [
    { "host": "my-cluster", "remote_socket": "/home/you/.local/share/filebox/hub.sock" }
  ]
}
```

And on the remote Agent (`agent.toml`), no `hub`, no `ws://`, no `127.0.0.1`, and no `FILEBOX_ALLOW_INSECURE_HUB=1`:

```toml
ssh_tunnel_socket = "/home/you/.local/share/filebox/hub.sock"
token = "..."
name = "Lab GPU"        # display name in the sidebar only; unrelated to SSH alias
```

> TCP `remote_port` / `ssh_tunnel_port` remain supported (mutually exclusive with `remote_socket` / `ssh_tunnel_socket`). If `~/.ssh/config` already defines `RemoteForward`, you can also write `"my-cluster"` directly in `ssh_hosts`.

- Every alias must match an explicit `Host` entry in `~/.ssh/config` (or its `Include` files; catch-all `Host *` is rejected). Keep hostname, user, port, keys, `ProxyJump`, and optional `RemoteForward` in `~/.ssh/config`.
- **Private Unix socket (recommended)**: absolute path under a private user-owned directory, not `/tmp` (≤ 103 bytes, no `~`, `..`, or `:`). Avoids TCP port collisions on shared clusters and recovers immediately from stale half-open `sshd` sockets without root: only after a `listen path` forwarding bind failure, the Hub runs `umask 077 && mkdir -p -- '<parent>'` and unlinks the target only if it is a real non-symlink socket (never touches non-socket files or symlinks). **Each remote `remote_socket` path must only be used by a single Hub instance** (cleanup cannot distinguish a stale socket from a live listener held by another Hub).
- **Decoupled from `listen_addr` (no default port)**: specify `remote_socket`, `remote_port`, or `RemoteForward` in `~/.ssh/config`. Entries with none log a warning and wait until explicitly configured.
- Fault-isolated: each host runs in its own task. Missing configs, bad aliases, missing `ssh`, or unreachable machines only log warnings and skip/retry that single host — they never crash the Hub or affect other hosts or direct Agents.
- Uses `BatchMode=yes`, `ConnectTimeout=15`, `ConnectionAttempts=1`, `ServerAliveInterval=15`, `ServerAliveCountMax=3`, `TCPKeepAlive=no`, `Compression=no`, `ForwardAgent=no`, `PermitLocalCommand=no`, `ControlMaster=no`, `ControlPath=none`, `ControlPersist=no`, and `ExitOnForwardFailure=yes`, with gentle 10s–60s randomized backoff (10s → 10–20s → 20–40s → 30–60s forever, reset after 30s stable uptime) and bounded shutdown abort.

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
