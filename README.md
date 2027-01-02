<p align="center">
  <img src=".github/assets/filebox-whale-girl.png" alt="filebox whale mascot holding a folder box" width="220">
</p>

<h1 align="center">filebox</h1>

<p align="center">
  <strong>Browse the files on any server from one secure web page.</strong>
</p>

<p align="center">
  <a href="https://github.com/4staying/filebox/releases/latest"><img src="https://img.shields.io/github/v/release/4staying/filebox?sort=semver" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" alt="License: Apache-2.0"></a>
</p>

<p align="center">
  <a href="https://4staying.github.io/filebox/">
    <img src=".github/assets/filebox-multitab-pdf.png" alt="filebox web UI: six preview tabs open (PDF report, figure, Python script, CSV, Markdown, PowerPoint); the active tab shows a multi-page PDF lab report with a correlation heatmap and a QC table" width="100%">
  </a>
</p>

filebox is a read-only remote file browser with system monitoring. Install a
small agent on each machine you want to reach, host the hub on a server you
control, and open a single URL — from your desktop or your phone, wherever
you are. Every machine is one click away, with no public IP on the target,
no port forwarding, and no SSH gymnastics.

> **[Documentation →](https://4staying.github.io/filebox/)** — install,
> connect, and use every feature, with screenshots of the real UI.
>
> **[中文文档 →](https://4staying.github.io/filebox/zh/)** — 安装、连接、浏览、多标签预览、搜索、合集、传输与端口转发。

## Why filebox

Most coding agents are built for software developers. filebox is built for
the people those agents tend to overlook: researchers and analysts who need
to *see* their results — the figures, the PDFs, the logs — to be confident
the results are right. While the tooling world drifts toward hosted,
editor-centric workflows, research still lives on self-hosted servers, where
results are files. filebox gives that world a dependable front door — one
click away from any browser, laptop, phone, or tablet — so a result can be
checked from the lab bench, the conference hall, or the train home.

## How it works

```text
Browser ──HTTPS──▶ Hub ◀──WSS (outbound)── Agent ──▶ local files
```

- **Web app** — the browser interface you use to browse, search, and monitor.
- **Hub** — one central server that authenticates users, serves the web app,
  and routes every request to the right machine.
- **Agent** — a small daemon installed on each machine whose files you want
  to reach.

Agents always connect **outward** to the hub. The machines you want to reach
need no inbound ports and no public address — only the hub has to be
reachable. When a machine comes back after an outage, its agent reconnects
on its own, with no duplicate entries and no lost configuration.

## Features

### File browsing

- Smooth file lists even in very large directories
- Directory tree and breadcrumb address bar with paste-and-go and autocomplete
- Filter by filename pattern or modification date
- File-type badges and recently-changed highlighting
- Remembers your place — positions survive a page refresh
- Pin folders you use often for one-click access
- Click a preview's path to open its folder in Files or reveal it in Explorer

### Search

- Find by file name, folder name/path, or search file contents with regular expressions
- Scope a search to a folder, filter by extension, skip noise folders such
  as `node_modules` or `venv`
- Live progress with cancel — safe on very large trees

### Collections

- Save named lists of files from any of a machine's folders
- View items side by side, remove them, or jump to their original location
- Stored on the machine; nothing is moved or copied — they are virtual references

### Ports

- **Switchboard** keeps fixed loopback addresses on each Agent. Change a listening port or switch targets without interrupting existing local connections. Only settings and status travel through the Hub.
- Open Agent-local web apps (Jupyter, TensorBoard, dashboards) at `/_fwd/<agent>/<port>/` over multiplexed tunnels — HTTP, SSE, and WebSockets work with no SSH tunnel or base-path setup
- Loopback-only and deny-all by default: allowlist ports on the Agent via `trusted_ports` / `FILEBOX_AGENT_TRUSTED_PORTS` (only forward trusted apps)
- Optional **App uses this base path** mode (`keep_prefix`) for apps mounted on a fixed prefix; see the [Ports guide](https://4staying.github.io/filebox/features/ports)

### Preview

- [Two-pane preview workspace](website/docs/features/tabs.md) with drag-and-drop, keyboard controls and a searchable tab list
- Compare different pages of one PDF, or keep a report beside code and tables. Both panes retain their own reading positions
- Markdown, code (find, wrap, syntax highlighting), PDF, images (zoom and
  pan, including TIFF), HTML in a sandboxed session, and CSV tables
- Quarto (`.qmd`) and R Markdown (`.rmd`, `.rmarkdown`) as read-only source
  with front-matter and code-chunk highlighting (not executed)
- Jupyter notebooks (`.ipynb`) with Markdown, code, text/error output and
  images, without running a kernel
- HTML with relative links and self-contained Quarto/Pandoc reports, with
  an option to open a sandboxed report in a new window
- Optional Office conversion: Word and PowerPoint open as PDF, spreadsheets
  as per-sheet CSV
- Browse neighboring files in a temporary tab, reopen recently closed files and optionally restore tabs after reloading the page
- Oversized files ask before loading instead of freezing the browser

### System monitoring

- CPU, memory, and load overview
- Per-user resource share
- Process table with per-process details

### Security

- Browsing is read-only. Transfer writes only to its dedicated scratch folder.
  Web forwarding requires an Agent-local `trusted_ports` entry (deny-all by default).
  The Agent excludes every Web-authorized port from both ends of Switchboard routes.
- Per-user logins; a separate token authenticates each machine
- Sensitive files (credentials, private keys, shell history, `.env`, and
  more) are denied by default, even inside allowed folders
- Browsing is strictly confined to the folders you allow — symlinks,
  `..`, and other escape routes are blocked
- Several Hubs on one host keep separate logins; changing the Agent token or
  Hub port requires signing in again

### Operations

- Works on phones and tablets — browse, search, and monitor from anywhere,
  not just at your desk
- Live status feed with request progress and cancellation
- Agents reconnect automatically after outages — identity persists, no duplicates
- Browsing, heartbeats and cancel stay responsive during slow transfers
  (update the Agent as well as the Hub)
- One-command in-place updates

### Temp files

- **Transfer** view: drag small files onto the page and the agent stores them
  in one dedicated scratch folder — the only path where an agent ever writes.
  Per-file and total quotas, no overwrites, one-click cleanup, and the folder
  is never browsable as a normal root.
- Paste screenshots or copied images with Ctrl/Cmd+V in Transfer; they use
  the same limits as dropped files

## Markdown math

Markdown previews render math locally with KaTeX (no CDN). Supported forms:
`$...$`, `$$...$$` (inline or multiline), `\(...\)`, `\[...\]`, GitHub's
`` $`...`$ ``, and fenced `math`, `latex`, `tex`, or `katex` blocks.
Standalone `math`, `displaymath`, `equation`, `align`, `alignat`, `gather`,
`aligned`, and `gathered` LaTeX environments are recognized, including starred
variants where supported. Matrices, cases, and other KaTeX-supported commands
work inside math delimiters.

Ordinary code spans/blocks remain literal. Single-dollar inline math must not
start/end with whitespace or end immediately before a digit, to avoid common
currency ambiguities; escape literal dollars as `\$`. Use double dollars or
LaTeX delimiters for display math. Wide display formulas scroll horizontally.
Unsupported/invalid TeX stays readable rather than breaking the preview; this
is KaTeX compatibility, not a full LaTeX engine with arbitrary packages.

## Quick Start

The hub lives on a central server you control — a small VPS, an internal
machine, or a container. Agents go on the machines whose files you want to
reach. Browsers only ever talk to the hub.

### Step 1 — Deploy the hub on a central server

Download the latest
[release](https://github.com/4staying/filebox/releases/latest)
(`filebox-hub-<version>-x86_64-musl.tar.gz`), extract it, and start:

```bash
tar xzf filebox-hub-*-x86_64-musl.tar.gz
cd filebox-hub-*
./bin/hub --init-config     # creates config/hub.json; prints the agent token once
./bin/hub                   # listens on :3000 by default
```

`--init-config` walks you through the listen address, admin credentials, and
the agent token (stored hashed, printed once). The hub serves the web app
itself, so the URL is all your users need.

**HTTPS in production.** Put the hub behind a reverse proxy that terminates
TLS — nginx, Caddy, or Traefik all work. Example nginx server block:

```nginx
server {
    listen 443 ssl;
    server_name filebox.example.com;

    ssl_certificate     /path/to/cert.pem;
    ssl_certificate_key /path/to/key.pem;

    location / {
        proxy_pass http://127.0.0.1:3000;
        # Preserve the port for HTTPS listeners other than 443.
        proxy_set_header Host $http_host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # WebSocket (agent connections) and live status updates
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_buffering off;
        proxy_cache off;
        # Session Manager cold loads on remote/HPC hosts can exceed nginx's default 60s.
        proxy_read_timeout 360s;
        proxy_send_timeout 360s;
    }
}
```

HTTPS is what keeps the agent token private in transit, so always terminate
TLS in production.

### Step 2 — Deploy agents on your machines

On each machine, download
`filebox-agent-<version>-x86_64-musl.tar.gz`, extract, and start:

```bash
tar xzf filebox-agent-*-x86_64-musl.tar.gz
cd filebox-agent-*
./agent --init-config      # paste the token printed by the hub
./agent
```

Or configure with environment variables (handy for systemd or containers):

```bash
export FILEBOX_AGENT_HUB="https://filebox.example.com"
export FILEBOX_AGENT_TOKEN="the-token-from-step-1"
export FILEBOX_AGENT_NAME="web-01"
export FILEBOX_AGENT_DATA_DIR="/var/lib/filebox"
./agent
```

That's it — the agent dials out to the hub and appears in the sidebar. No
inbound ports to open on the firewall.

### Step 3 — Log in and browse

Open `https://filebox.example.com` in any browser — desktop, phone, or
tablet — log in, pick a machine, and add the folders you want to expose
(Settings → Add Root). Files, search, collections, and monitoring all work
from there, whether you are at your desk or on the go.

### Updating

```bash
./bin/hub --update    # downloads the latest release, verifies checksums,
./agent --update      # and replaces the install in place
```

### Building from source

```bash
git clone https://github.com/4staying/filebox.git
cd filebox && cd frontend && npm install && npm run build && cd ..
cargo build --release
```

Most users never need this — see [`docs/`](docs/) for development details.

## Configuration reference

### Hub (`config/hub.json`, created by `--init-config`)

| Field | Description | Default |
|-------|-------------|---------|
| `listen_addr` | Address the hub listens on | `0.0.0.0:3000` |
| `agent_token_hash` | Hash of the agent token (set during init) | required |
| `users` | Login accounts | required |
| `ssh_hosts` | Optional host aliases from `~/.ssh/config` for Hub-initiated SSH reverse tunnels (alongside direct outbound agents). Each entry is `{"host": "alias", "remote_socket": "/abs/path.sock"}` (recommended), `{"host": "alias", "remote_port": 28983}`, or `"alias"` when `RemoteForward` is set in `~/.ssh/config`. | `[]` |

Optional Hub environment variables:

| Variable | Description | Default |
|----------|-------------|---------|
| `FILEBOX_QUIC_LISTEN_ADDR` | Enable native QUIC for Web forwarding: `on` / `true` / `1` (binds UDP 443 on the HTTP listener IP) or an explicit socket address (e.g. `127.0.0.1:8443`). Empty, `off`, `false`, or `0` keep QUIC disabled. | off |

#### SSH reverse-tunnel hosts (optional)

When a remote machine has slow or blocked outbound connectivity to the hub
while hub → remote SSH (port 22) is fast, list only the host alias name(s)
that already exist in the hub user's `~/.ssh/config`. Direct outbound agents
continue to connect normally at the same time — no mode switch is needed:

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

- `--init-config` also prompts optionally for comma-separated SSH host
  aliases (leave blank for direct connections only).
- Every alias in `ssh_hosts` must match an explicit `Host` entry in
  `~/.ssh/config` (or its `Include` files; catch-all `Host *` is rejected).
  All SSH settings (hostname, user, port, key, `ProxyJump`, optional
  `RemoteForward`) stay in `~/.ssh/config`.
- Fault-isolated by design: each host runs in its own task. A missing
  `~/.ssh/config`, invalid/missing alias, absent `ssh` binary, or
  unreachable host only logs warnings and skips or retries that single host;
  it never crashes the hub or impacts other SSH hosts or direct agents.
- Before each reconnect, the hub re-checks `~/.ssh/config` (bounded by a
  timeout on the blocking pool) and re-probes `RemoteForward` with `ssh -G`,
  so config edits take effect automatically.
- **Decoupled from `listen_addr` (no default port)**: changing Hub's local
  listener port or putting it behind nginx never changes the remote tunnel,
  and no hardcoded global default port is assumed.
  - **Private Unix socket (recommended)**:
    `{"host": "my-cluster", "remote_socket": "/home/you/.local/share/filebox/hub.sock"}`
    — no TCP port collisions on shared clusters, absolute path required (≤ 103
    bytes, no `~`, `..`, or `:`). Put it under a private user-owned directory
    (not `/tmp`) so permissions stay restricted even if `sshd` overrides
    `StreamLocalBindMask`. Only after a `listen path` forwarding bind failure,
    the hub runs a one-shot cleanup (`umask 077 && mkdir -p -- '<parent>'`
    and unlinks `<sock>` only if it is a real non-symlink socket) so stale
    half-open `sshd` sockets recover immediately without root or touching
    non-socket files. **Each remote `remote_socket` path must only be used by
    a single Hub instance** (cleanup cannot distinguish a stale socket from a
    live listener held by another Hub).
  - Explicit TCP port (`{"host": "my-cluster", "remote_port": 28983}`):
    mutually exclusive with `remote_socket`; forwards remote `127.0.0.1:28983`
    to the hub's local address.
  - Name only (`"my-cluster"`): reuses `RemoteForward` from `~/.ssh/config`.
    If neither `remote_socket`, `remote_port`, nor `RemoteForward` is
    configured, that host logs a warning and skips tunnel setup until
    explicitly configured.
- The hub runs `ssh` with `BatchMode=yes`, `ConnectTimeout=15`,
  `ConnectionAttempts=1`, `ServerAliveInterval=15`,
  `ServerAliveCountMax=3`, `TCPKeepAlive=no`, `Compression=no`,
  `ForwardAgent=no`, `PermitLocalCommand=no`, `ControlMaster=no`,
  `ControlPath=none`, `ControlPersist=no`, and `ExitOnForwardFailure=yes`,
  with gentle randomized exponential backoff reconnect (10s → 10–20s →
  20–40s → 30–60s forever, reset to 10s after 30s stable uptime). Bounded stderr draining prevents memory/task leaks, and
  Hub shutdown aborts any task that misses the teardown deadline.
- All existing WebSocket auth, streaming, and forwarding paths are reused
  unchanged. On the remote machine, set `ssh_tunnel_socket` (matching
  `remote_socket`) or `ssh_tunnel_port` (matching `remote_port` /
  `RemoteForward`) in `agent.toml` — no `ws://`, no `127.0.0.1`, no `hub`
  URL, and no `FILEBOX_ALLOW_INSECURE_HUB=1` required.

### Agent (`agent.toml`, created by `--init-config`)

| Field | Environment variable | Description | Default |
|-------|---------------------|-------------|---------|
| `hub` | `FILEBOX_AGENT_HUB` | Hub URL (`https://`, `wss://`, or loopback `ws://127.0.0.1` / `ws://[::1]`) | required unless `ssh_tunnel_socket` or `ssh_tunnel_port` is set |
| `ssh_tunnel_socket` | `FILEBOX_AGENT_SSH_TUNNEL_SOCKET` | Private Unix socket path forwarded by the Hub's SSH reverse tunnel (mutually exclusive with `ssh_tunnel_port`; Unix only; no `ws://`, `127.0.0.1`, or `FILEBOX_ALLOW_INSECURE_HUB=1`). | unset |
| `ssh_tunnel_port` | `FILEBOX_AGENT_SSH_TUNNEL_PORT` | Explicit remote loopback port forwarded by the Hub's SSH reverse tunnel (mutually exclusive with `ssh_tunnel_socket`; no default port, `ws://`, `127.0.0.1`, or `FILEBOX_ALLOW_INSECURE_HUB=1`). | unset |
| `token` | `FILEBOX_AGENT_TOKEN` | Agent token | required |
| `name` | `FILEBOX_AGENT_NAME` | Name shown in the sidebar | `default-agent` |
| `data_dir` | `FILEBOX_AGENT_DATA_DIR` | Where the agent keeps its state | system data dir + `filebox` |
| — | `FILEBOX_AGENT_CONFIG` | Agent TOML file to load; environment values override TOML | `./agent.toml` |
| `port_forward` | `FILEBOX_AGENT_PORT_FORWARD` | Controls Web forwarding only. TOML `false` or environment values `off`, `false`, or `0` (case-insensitive) disable it. Other environment values enable it. Restart after changing. | `true` |
| `trusted_ports` | `FILEBOX_AGENT_TRUSTED_PORTS` | Comma-separated Web ports and inclusive ranges, e.g. `"3080,8888,9000-9010"`. Empty or unset denies Web forwarding for every port. `all` and lists covering every port prevent Agent startup. Environment overrides TOML. Restart after changing. | empty (deny all) |
| — | `FILEBOX_AGENT_SOFFICE` | Path to `soffice` (enables Office preview) | unset |
| — | `FILEBOX_AGENT_SOFFICE_DIR` | Directory containing `soffice` | unset |

## Office preview (optional)

Word and PowerPoint files open in the PDF viewer after the **agent** converts
them with LibreOffice. Spreadsheets (`xls`/`xlsx`/`xlsm`/`ods`) are exported
as one CSV per worksheet and use the CSV viewer. The hub never runs
LibreOffice; the agent never bundles it.

- **Headless only** — conversion always runs `soffice --headless`; no GUI or
  display server required.
- **Rootless-friendly** — install under your home directory and point the
  agent at that binary; no system packages or `sudo` needed.
- **Opt-in** — without a working `soffice`, the UI simply stays download-only
  for Office files. A browser setting can also turn conversion off.

### 1. Install LibreOffice rootless (no sudo)

Pick the tarball that matches the agent host and extract it **into your home
directory** — do not install system-wide.

**Debian / Ubuntu-style** (deb packages):

```bash
VERSION=26.2.5
PREFIX="$HOME/opt/libreoffice"
mkdir -p /tmp/lo-dl "$PREFIX" && cd /tmp/lo-dl
curl -L -O \
  "https://download.documentfoundation.org/libreoffice/stable/${VERSION}/deb/x86_64/LibreOffice_${VERSION}_Linux_x86-64_deb.tar.gz"
tar -xzf "LibreOffice_${VERSION}_Linux_x86-64_deb.tar.gz"
cd LibreOffice_*_Linux_x86-64_deb/DEBS
for deb in *.deb; do dpkg-deb -x "$deb" "$PREFIX"; done
```

**Rocky / RHEL-style** (rpm packages):

```bash
VERSION=26.2.5
PREFIX="$HOME/opt/libreoffice"
mkdir -p /tmp/lo-dl "$PREFIX" && cd /tmp/lo-dl
curl -L -O \
  "https://download.documentfoundation.org/libreoffice/stable/${VERSION}/rpm/x86_64/LibreOffice_${VERSION}_Linux_x86-64_rpm.tar.gz"
tar -xzf "LibreOffice_${VERSION}_Linux_x86-64_rpm.tar.gz"
cd LibreOffice_*_Linux_x86-64_rpm/RPMS
for rpm in *.rpm; do rpm2cpio "$rpm" | (cd "$PREFIX" && cpio -idm); done
```

Bump `VERSION` to whatever is current on
[Document Foundation downloads](https://www.libreoffice.org/download/download-libreoffice/).

### 2. Point the agent at `soffice`

```bash
export FILEBOX_AGENT_SOFFICE="$HOME/opt/libreoffice/opt/libreoffice26.2/program/soffice"
# Or: export FILEBOX_AGENT_SOFFICE_DIR="$HOME/opt/libreoffice/opt/libreoffice26.2/program"
```

Optional limits (defaults shown; the cache must fit at least one complete
converted file):

```bash
# FILEBOX_AGENT_OFFICE_TIMEOUT_SECS=120
# FILEBOX_AGENT_OFFICE_MAX_SRC_BYTES=536870912     # 512 MiB
# FILEBOX_AGENT_OFFICE_MAX_PDF_BYTES=1073741824    # 1 GiB combined derived output
# FILEBOX_AGENT_OFFICE_MAX_LOG_BYTES=8388608       # 8 MiB
# FILEBOX_AGENT_OFFICE_MAX_MEMORY_BYTES=2147483648 # 2 GiB resident memory (Linux)
# FILEBOX_AGENT_OFFICE_CACHE_BYTES=1073741824      # 1 GiB on-disk preview cache
```

Restart the agent after configuring. Conversion runs per request with
progress and cancel; a malformed or truncated result is discarded and
converted again rather than served from cache. If LibreOffice is later
removed, Office preview fails cleanly and file browsing keeps working.

### 3. Verify

```bash
# On the agent host
"$FILEBOX_AGENT_SOFFICE" --headless --version
```

For local bring-up notes, see
[`docs/local-debugging.md`](docs/local-debugging.md).

## Usage

### Add a root directory

1. Log in and select a machine in the sidebar
2. Open Settings → Add Root
3. Enter an absolute path (or `~/…` for a path under the machine's home)
4. Save — invalid paths are rejected without touching existing settings

### Browse files

Navigate with the tree, address bar, or folder clicks. Click a file to
preview it. In the tab menu, choose **Copy to other pane** to compare two
parts of the same file. On mobile, Back hides the preview and keeps the tabs. Use the filename and date filters as
needed, and pin frequently used folders from the sidebar.

### Use collections

Open Collections to create a named list, or add files to one directly from
the file list. Open a collection to preview its items, remove them, or open
a file's location in Files.

### Search a workspace

Open Search, choose Files (file names) or Content (text inside files), pick
a root and optional folder, and click a hit to open its parent folder.
Ignore lists and depth limits are set in the UI and applied per request.

### Forward local web apps (Ports)

Allowlist ports on the Agent (`trusted_ports = "8888,6006"` in `agent.toml` or
`FILEBOX_AGENT_TRUSTED_PORTS`) and restart it. Then open **Ports** in the UI,
add a port and label, and click **Open** to reach it at `/_fwd/<agent>/<port>/`.

#### Resilient forwarding

Upgrade the Hub and Agent together for forwarding protocol v3. The browser,
Hub URL, credentials and configuration files stay the same. Agents authenticate
over WSS first. By default Web forwards use WSS only. When QUIC is enabled on
the Hub, Agents race outbound QUIC and WSS data paths; the first working path
carries traffic while the others connect. Streaming lanes keep a second WSS
available for UDP outages within the existing WSS lane budget. Ordinary HTTP
lanes retain their own WSS fallback.

QUIC is disabled by default. To opt in on the Hub in production, set
`FILEBOX_QUIC_LISTEN_ADDR` to `on` / `true` / `1` (binds UDP 443 on the same
IP as the HTTP listener) or an explicit socket address (for example
`0.0.0.0:443` or `127.0.0.1:8443`). Empty, unset, `off`, `false`, or `0` keep
QUIC disabled. The Agent needs outbound UDP to that port on the configured Hub
hostname. An HTTP reverse proxy can continue to handle TCP 443. Native Filebox
QUIC needs direct UDP reachability or UDP forwarding to the Hub. A loopback-only
bind stays local. The advertised UDP port matches the bound port. QUIC is
disabled in development mode. Failure to bind or reach UDP leaves WSS
operational. Check Hub logs for `Forward QUIC listening` and either peer for
`Forward QUIC path attached`.

The authenticated control session supplies a temporary certificate and
one-use ticket. Each application connection has separate QUIC streams,
ordering, credit and replay state. A forwarded port can hold up to 224 of
the 256 concurrent slots per Agent. Small messages race across paths.
Large payloads get a head start on QUIC before WSS copies unconfirmed data.
The standby WSS defers bulk copies while that stream keeps making progress.
Cancelling a stream discards its pending journal entries before recovery.
Data already sent can still reach the app. Removing a port closes existing
Agent connections for that port, even if the port is immediately added back.
Replay is bounded and stays in memory. If a stream stops making ACK progress
for five minutes or exceeds its replay budget, it can be reset independently.
Existing streams have a three-minute grace period after control loss is
detected. Recovery requires the same processes, forwarding policy and live
application sockets. Application timeouts or process restarts can still
end a session.

### Keep a fixed local address (Ports → Switchboard)

Reserve a port on the selected Agent or leave **Fixed port** blank for automatic
selection. For example, use `127.0.0.1:12480` in a script on that machine and
switch its target from `3000` to `5173`. The fixed port and both targets must
be outside the Agent’s `trusted_ports`, even with Web forwarding disabled.
The Agent checks this locally. Saved Web forwards have no effect on the check.
An empty Web allowlist leaves Switchboard available.
Use **Add outlet** for more addresses, or **Edit port** to change an existing
address while keeping its target. If the new port is busy, the old one stays live.
**Disconnect** keeps the port reserved. **Release** closes its sessions and frees
the port. The Agent saves wiring in `<data_dir>/agent_state.json` and checks
both endpoints again before restoring a route. A missing wiring section starts
empty. Update the Agent to enforce these checks and reload the updated Hub UI.

### Monitor the Hub

Open **Hub → Activity** with or without a selected Agent. The two live rates
share a five-second window with every browser and Agent. New connections
contribute zero for the time before they started. **Browsers** groups tabs
by login, and **Agents** shows each connected machine's contribution.
The Hub estimates tab counts from open event streams. Recently disconnected
browsers can remain visible for up to a minute. All signed-in users can see
these summaries.

Choose **1h**, **6h** or **24h** and point at a bar, tap it or use the arrow
keys to inspect an interval. Blue covers file downloads, previews and temporary
uploads. Green covers Web forwards, including upgraded WebSocket connections.
The Hub counts HTTP bodies and upgraded streams (including WebSocket frames)
once on the browser side. For downloads it counts each chunk handed to HTTP.
Canceling a download can leave some of those bytes buffered before they reach
the browser. Unsent prefetch, HTTP headers, TLS overhead, the separate Agent
link, polling and Agent-local Switchboard traffic are excluded. Both daily
totals cover the last 24 hours to minute resolution. Gray gaps indicate
missing samples.

The Hub saves one row of aggregate counters per minute beside its config.
The default `hub.json` uses `activity.sqlite`. Custom configs have independent
files such as `office.json.activity.sqlite`. With `FILEBOX_LISTEN_ADDR` or an
ephemeral port, the filename also includes the bound address and port.
Config-free development uses a separate file per listener in the working
directory. A new filename starts a separate history. The Hub leaves any
previously shared database in place and does not copy it to other instances.

The Hub retains 24 hours and flushes the partial minute on normal shutdown.
A crash can lose the current minute. When storage fails, the Hub keeps
sampling in memory and retries each minute. If the database disappears
while the Hub is running, the next successful flush rebuilds it from the
in-memory window. The activity database contains no paths, session
identifiers or browser details.

Update the Hub and frontend together. Existing Agents need no update.

### Monitor a machine

Open Stats to see CPU, memory, and load; the Users tab breaks usage down per
account; the Processes tab lists running processes with details.

On shared many-core hosts, the Agent uses two Tokio async workers rather
than one per CPU. System monitoring scans processes serially on a blocking
worker, without an all-core Rayon pool. Cached stats remain available while
a refresh runs; concurrent cold requests share the first snapshot. Refreshes
are demand-driven (default TTL 60 seconds, `FILEBOX_AGENT_STATS_TTL_SECS`).

This bounds scheduler and monitoring parallelism, not the whole process's CPU
quota: file I/O and child programs have separate concurrency.
The Agent does not pin CPUs or alter child-process priorities. Keeping blocking
I/O separate lets heartbeats and cancellation run during slow work; a fully
saturated host can still delay them. For strict CPU isolation, configure a
cpuset/cgroup through your host administrator or job scheduler.

### Sensitive file protection

The following kinds of files are denied by default (abbreviated):

```text
.git/  .ssh/  .gnupg/  .aws/  .kube/
.env*  *.pem  *.key  id_*  credentials*.json  *.sqlite*
...
```

## License

Licensed under the [Apache License, Version 2.0](LICENSE). See [NOTICE](NOTICE) for attribution.
