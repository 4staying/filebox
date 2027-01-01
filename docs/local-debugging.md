# Local Debugging Guide

Use this guide to start a local Hub and Agent. Before restarting processes,
check which Hub is listening and reproduce the problem with the curl probes
in §2. If those succeed, check the browser settings in §4–5.

## Intermittent loss and file-transfer stalls

Both Browser → Hub and Agent → Hub use reliable TCP streams. Packet loss is
retransmitted by TCP; the application cannot infer a count of lost packets
from a delayed WebSocket message. Measure each leg separately, including RTT,
stall duration, and whether the problem occurs only during a large download.

The agent keeps socket writes in an independent, bounded task. Directory/stat
responses have their own queue, so a backlog of file chunks does not have to
drain before those responses can be selected. Incoming requests and Cancel
remain processable while a write is blocked, until the bounded control queue
fills. At that point intake pauses until there is room for a complete reply;
congestion alone does not disconnect the agent. Writer failure and the inbound
silence deadline remain monitored during that pause. TCP_NODELAY avoids additional
small-message batching delays. These changes require updating the **Agent**;
updating only the Hub/frontend does not activate them.

The handshake sets the initial profile. With resumable forwarding, control Pong
round trips update the control profile. Data lanes use their own cumulative ACK
delay, including queueing and retransmissions. A slower sample increases the
budget immediately. Eight faster samples lower it by one level. On ordinary links the
Agent still bounds a control write at 10 seconds and inbound silence at 45
seconds. The first connect attempt has a 10 second budget. After a timeout the
Agent allows 90 seconds for DNS, TCP, TLS and WebSocket upgrade. A failed
handshake does not count as stable uptime. Outgoing heartbeats never reset the
receive watchdog. The following budgets are in seconds.

| Handshake round trip | Control write | Agent / Hub silent | Data open | Data write | Data silent | Max data chunk |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Under 1 s | 10 | 45 / 90 | 30 | 25 | 45 | 64 KiB |
| 1 to under 6 s | 45 | 120 / 135 | 75 | 60 | 120 | 16 KiB |
| 6 s or more | 90 | 210 / 225 | 150 | 120 | 210 | 8 KiB |

### Web forwarding on high-latency links

Upgrade **both Hub and Agent**. Existing configuration files, loopback-only
dialing and trusted ports stay in place. The v2 capability is optional. An old
peer uses the existing single-socket mux or the legacy tunnel. Upgraded peers
reserve two independent WebSockets for streams even if the network is fast at
registration. Ordinary traffic has two sockets under the default four-socket
budget. A cap of two reserves one per group, and a cap of one shares a single
lane. All v2 lanes can repair a broken socket.

With separate v2 groups, the Hub permits at most 240 ordinary streams within
the existing 256-stream limit for each Agent. Explicit and learned streaming
requests can use the remaining 16 slots as well as any unused shared slots.
A request that first reveals SSE in its response still counts as ordinary.
Waiting for either quota shares one 30-second deadline. Admission only
reserves Hub capacity. The local service or the Agent can still be busy.

The pool retains live streams during a complete data outage. New requests
prefer an attached path and can open a spare within the physical socket cap.
If every path is being repaired and there is no spare, they wait within the
connection deadline. Browser cancellation drops the request. Only the bounded
shared v2 handshake may finish in the background. Before a new Open, the Hub
rechecks the forwarding generation, port and trust, including pending removals.
This protects queued work. An application may already have processed bytes
sent before an outage. Never assume cancellation rolls back a committed POST.

WebSocket upgrades and requests explicitly accepting SSE, NDJSON, JSON
sequences or streaming JSON use the stream group. When only the response
reveals streaming, the committed request stays on its original lane. A new
download waits for a spare when capacity permits. The Hub remembers up to
128 hashed method/path hints per forwarding generation for ten minutes,
without retaining query parameters or bodies. The next matching request can
start on the stream group. A non-streaming response removes the hint.
At capacity, requests may still share a lane.

#### Recovery and limits

* Every new or replacement socket uses a fresh single-use ticket scoped to the
  authenticated agent and forwarding generation. The first ready path starts
  immediately. Each copy pulls from the same bounded log of compressed mux
  frames. Sequence numbers cover OPEN, DATA, WINDOW_UPDATE, FIN and RST.
  A cumulative ACK means accepted into the receiving mux queue. Both endpoints
  discard duplicates by sequence number, including late copies after repair.
  Only the transport retries bytes. It never redials an established application
  connection or reissues a committed POST to restore a stream.
* The log holds at most 4096 frames or 4 MiB per direction per logical lane.
  Full logs apply backpressure. The mux retains byte credit and a frame limit
  per stream. The bounded control queue fails the lane on overflow, avoiding
  silent loss of credit or reset frames. A socket write stall or missing
  heartbeat triggers a replacement with backoff. Rapid disconnects after
  an upgrade also back off. A failed replacement leaves a live path in place.
  Excess flow credit resets the offending stream. Around 300 seconds without
  receive or outstanding ACK progress ends the logical lane. In-flight data
  lives only in process memory.
* When the control socket fails, the Hub marks the agent offline and declines
  new work. Only resumable forwarding can survive for a further 180 seconds
  after loss is detected. Rebinding requires authenticated registration by
  the same process, unchanged forward revision and trusted list, no pending
  forward change and a valid epoch. Each new application dial still checks
  Agent-local policy. A new instance or expired lease discards old lanes.
  Logout, expiry and forward removal cancel the corresponding browser scope
  immediately. Control reconnection creates a new registration for all
  non-forwarding work. Sessions and file requests retain normal cancellation.
* Both sockets may share an underlying route. A full outage past the budgets,
  application timeout or process restart can still end an established stream.
  Use application-level reconnect and replay cursors when needed. SSE services
  can send event IDs and honor `Last-Event-ID`. For a reverse proxy check
  upgrades on `/ws/agent`, `/ws/agent-data` and `/_fwd/`, disable buffering
  for streaming and allow for the longest recovery interval.
* Enable `RUST_LOG=info,hub::ws=debug,hub::fwd=debug` on the Hub and
  `RUST_LOG=info,agent::connection=debug,agent::tunnel_mux=debug` on the Agent.
  Look for `Forward lease installed`, `resumed=true` and `Forward path repair`.
  `Forward paths unavailable` records the first repair attempt with no path.
  `Forward path available again` reports elapsed repair time in milliseconds
  until the first successful handshake. Check both slot IDs for full redundancy.
  `Forward ACK progress deadline expired` indicates that the replay log could
  no longer advance. A successful handshake alone cannot prove delivery.
  Check the actual application stream and local connection count in addition
  to registration state.

For offline forwarding checks on a workstation, run
`python3 scripts/session-wan/memory.py` from the repository root. It uses a
reviewed list of in-memory tests with no loopback listeners or external
connections. See [simulation coverage and limits](../scripts/session-wan/README.md).

### Additional transport checks for an isolated lab

The following broader test filters include real sockets. Loopback connections
can trigger system network filters, even when all endpoints are local.

```bash
cargo test -p filebox-agent connection::
cargo test -p filebox-hub temp_proxy::
cargo test -p filebox-protocol --features tunnel-transport tunnel_pair::
cargo test -p filebox-agent tunnel_mux::
cargo test -p filebox-hub fwd::
```

They cover repeated backpressure pauses, data integrity, directory/heartbeat
queue fairness, request-burst backpressure, ordered two-frame resource replies,
write timeout, teardown, and a silent Hub on a real loopback
WebSocket. Backpressure simulation is **not** a packet-loss benchmark. For
deployment measurements, compare a large download plus repeated directory
requests under the same bandwidth/RTT/loss pattern on an isolated test link;
record throughput, directory latency, reconnect count, and downloaded checksum.
Do not apply host-wide network impairment to a production machine.

---

## 0. Mental model (read first)

```text
Browser ──HTTP──▶ Hub ◀──WS(outbound)── Agent ──▶ local files
```

- File browsing requires a live Hub and a connected Agent. Vite alone has no
  mock backend.
- The Hub serves `frontend/dist` from disk. Rebuild the frontend with
  `npm --prefix frontend run build` to pick up changes without restarting the Hub.
- Agents connect to `/ws/agent` and reconnect automatically after a Hub restart.
  Browsers communicate only with the Hub.

---

## 1. Standard bring-up

### Prerequisites

```bash
command -v cargo      # Rust toolchain
command -v node       # Node (frontend build)
ls target/release/hub target/release/agent 2>/dev/null  # prebuilt? if not, cargo build --release
```

You do **not** need `mkpasswd`, `hub.json`, or `agent.toml` for local work.
`FILEBOX_DEV_MODE=1` gives you insecure defaults bound to `127.0.0.1` —
exactly what local debugging wants.

### Dev-mode defaults (no config files needed)

| Thing | Value |
|---|---|
| Hub bind | `127.0.0.1:3000` (override via `FILEBOX_LISTEN_ADDR`) |
| Login | `admin` / `dev-password` |
| Agent token | `dev-token` |
| Session cookie | `filebox_session_<suffix>` (8-hex opaque suffix; **no `Secure` flag** so HTTP works) |
| CSRF cookie | `filebox_csrf_<suffix>` (readable by JS; send as `X-CSRF-Token` header only) |

### Step 1 — Build the frontend

Any frontend change requires this, or the Hub serves stale JS:

```bash
cd frontend && npx vite build && cd ..
```

Verify the build references match what the Hub will serve:

```bash
grep -oE 'assets/index-[A-Za-z0-9_-]+\.js' frontend/dist/index.html
curl -s http://127.0.0.1:3000/ | grep -oE 'assets/index-[A-Za-z0-9_-]+\.js'
# Must be identical. If the Hub serves a different hash, it's reading a
# different frontend/dist (set FILEBOX_FRONTEND_DIR explicitly).
```

### Step 2 — Start the Hub

```bash
FILEBOX_DEV_MODE=1 \
FILEBOX_FRONTEND_DIR="$(pwd)/frontend/dist" \
RUST_LOG=info \
./target/release/hub
```

Always set `FILEBOX_FRONTEND_DIR` to an absolute path. Without it the Hub
walks up from the binary looking for `frontend/dist`; if your shell's cwd
differs from where you expect, it can serve the wrong (or no) dist.

Rebuild the Hub binary only when you changed Rust. Frontend-only changes
do not need a Hub restart (ServeDir reads disk live).

### Step 3 — Start an Agent

Pick a directory with files you want to browse, then:

```bash
FILEBOX_AGENT_HUB="ws://127.0.0.1:3000" \
FILEBOX_AGENT_TOKEN="dev-token" \
FILEBOX_AGENT_NAME="local" \
FILEBOX_ALLOW_INSECURE_HUB=1 \
./target/release/agent
```

`FILEBOX_ALLOW_INSECURE_HUB=1` is mandatory for a plaintext (`ws://`) hub
URL. The agent refuses to dial otherwise.

> Agents persist `agent_id` under their data dir. If you start two agents
> pointing at the same data dir they will fight over one identity. Give
> each its own `FILEBOX_AGENT_DATA_DIR` if you run more than one.

### Step 4 — Seed test data

Create files that exercise the thing you are testing. For UI work
(truncation, alignment, long names), make names that only differ at the
end:

```bash
mkdir -p /tmp/fbx_demo/reports
cd /tmp/fbx_demo/reports
for n in 1503 1607 1708 1854 2031; do
  touch "2025_AUTOMATIC_SERVICE_MODIFY_REWIND_A_${n}.md"
done
touch README.md a.md data.csv   # mix in short names too
```

Then add `/tmp/fbx_demo` as a root via the UI (Settings), or via the API
(see §3). Files dropped into an existing root are usually visible on the
next list; the agent has an mtime-keyed `DirCache` (cleared on root apply),
so if a listing looks stale after an in-place overwrite that keeps the
same mtime, refresh or wait for cache invalidation.

---

## 2. Backend API probes (do this BEFORE blaming the frontend)

Test the same request with curl before investigating the UI. Use
`--noproxy '*'` for local probes to avoid sending loopback traffic through
a configured proxy (see §5).

### Authenticate and keep the cookie

```bash
# Each login consumes a fresh challenge. The Hub hashes the exact nonce string.
POW_JSON=$(curl -s --noproxy '*' http://127.0.0.1:3000/api/pow/challenge)
POW_ID=$(printf '%s' "$POW_JSON" \
  | python3 -c "import sys,json;print(json.load(sys.stdin)['id'])")
POW_NONCE=$(printf '%s' "$POW_JSON" | python3 -c "
import sys, json, hashlib
ch = json.load(sys.stdin)
prefix = f\"{ch['id']}:{ch['salt']}:\"
target = ch['difficulty']
nonce = 0
while True:
    digest = hashlib.sha256((prefix + str(nonce)).encode()).digest()
    if int.from_bytes(digest, 'big') >> (256 - target) == 0:
        break
    nonce += 1
print(nonce)")

# Save both cookies and check their flags on the same login.
# In dev mode neither cookie should have the Secure flag.
curl -sS -D - -c /tmp/fb.cookie --noproxy '*' \
  -X POST http://127.0.0.1:3000/api/session/exchange \
  -H 'Content-Type: application/json' \
  -d "{\"username\":\"admin\",\"password\":\"dev-password\",\"pow_id\":\"$POW_ID\",\"pow_nonce\":\"$POW_NONCE\"}" \
  -o /tmp/fb.login.json \
  | sed -nE 's/^([Ss]et-[Cc]ookie: [^=]+=)[^;]*/\1[redacted]/p'

CSRF=$(python3 -c "import json;print(json.load(open('/tmp/fb.login.json'))['csrf_token'])")
```

### Probe the data path

```bash
# Health (no auth)
curl -s --noproxy '*' http://127.0.0.1:3000/api/health

# Agents (auth + CSRF required) — the key signal for "No agents connected"
curl -s -b /tmp/fb.cookie --noproxy '*' \
  -H "X-CSRF-Token: $CSRF" \
  http://127.0.0.1:3000/api/agents

# List a directory: agent_id + root + path
AGENT_ID=$(curl -s -b /tmp/fb.cookie --noproxy '*' \
  -H "X-CSRF-Token: $CSRF" \
  http://127.0.0.1:3000/api/agents \
  | python3 -c "import sys,json;print(json.load(sys.stdin)[0]['id'])")
curl -s -b /tmp/fb.cookie --noproxy '*' \
  -H "X-CSRF-Token: $CSRF" \
  "http://127.0.0.1:3000/api/fs/list?agent_id=$AGENT_ID&root=<ROOT>&path=/&limit=200"

# SSE stream — mint a short-lived GET access token (EventSource cannot set headers)
ACCESS=$(curl -s -b /tmp/fb.cookie --noproxy '*' \
  -H "X-CSRF-Token: $CSRF" \
  -H 'Content-Type: application/json' \
  -d '{"purpose":"events"}' \
  http://127.0.0.1:3000/api/access-tokens \
  | python3 -c "import sys,json;print(json.load(sys.stdin)['token'])")
curl -s -N -b /tmp/fb.cookie --noproxy '*' \
  -H 'Accept: text/event-stream' \
  "http://127.0.0.1:3000/api/events?access_token=$ACCESS"
```

### Key endpoints (verified against `routes.rs`)

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/api/health` | no | Liveness + version |
| GET | `/api/pow/challenge` | no (IP rate limited) | Fresh login proof-of-work challenge (single-use, 5 min TTL, no-store) |
| POST | `/api/session/exchange` | no | Login → sets session + CSRF cookies (requires `pow_id` + `pow_nonce`) |
| POST | `/api/session/logout` | yes + CSRF | Logout → clears cookies |
| GET | `/api/agents` | yes + CSRF | List agents (the "No agents connected" source) |
| GET | `/api/agents/{id}` | yes | One agent + roots + collections |
| GET / PUT | `/api/agents/{id}/resources` | yes | Resource snapshot / full replace |
| POST | `/api/agents/{id}/roots` | yes | Add root |
| PATCH / DELETE | `/api/agents/{id}/roots/{name}` | yes | Update / remove root |
| POST | `/api/agents/{id}/collections` | yes | Create collection (optional initial item) |
| PATCH / DELETE | `/api/agents/{id}/collections/{name}` | yes | Mutate / delete collection |
| POST | `/api/agents/{id}/workspace-search` | yes | Workspace Search (find / content modes) |
| GET | `/api/fs/list` | yes | Directory listing (proxied to agent) |
| GET | `/api/fs/stat` | yes | File metadata |
| GET | `/api/file/raw` | yes + CSRF header, or `access_token` | File bytes |
| POST | `/api/access-tokens` | yes + CSRF | Mint short-lived GET bearer (`file_raw` / `events`) |
| POST | `/api/preview/sessions` | yes | HTML preview session token |
| GET | `/api/preview/{token}/{*path}` | token | HTML relative asset |
| GET | `/api/agents/{id}/sys-stats` | yes | CPU/mem/etc |
| POST | `/api/cancel` | yes | Cancel in-flight request |
| GET | `/api/events` | yes + CSRF header, or `access_token` | SSE stream of agent events |
| WS | `/ws/agent` | token | Agent → Hub (agents only) |

### Upload backpressure verification

Stall an upload writer until its sixteen-frame queue fills: the upload fails
with `temp_upload_stalled` while Ping and Cancel still work. Cancel or disconnect
after queuing the final chunk: work not yet writing must not publish, and the
worker must clean partial staging/quota. A native syscall already in progress
may finish before cancellation; its global worker slot remains occupied across
reconnects until it returns.

Upload bodies with HTTP frames above or across 512 KiB must be re-chunked with
correct offsets, including an empty final frame for exact multiples. Congestion
must return HTTP 503, `retryable: true`, and a Transfer notice asking for retry.

Regression checks:

```bash
cargo test -p filebox-agent connection::
cargo test -p filebox-hub temp_proxy::
```

## 3. Adding roots and collections via API

Roots and collections are normally managed from the UI. For automation:

```bash
# Add a root (absolute path, or ~/… under the agent's home)
curl -s -b /tmp/fb.cookie --noproxy '*' \
  -X POST "http://127.0.0.1:3000/api/agents/$AGENT_ID/roots" \
  -H 'Content-Type: application/json' \
  -d '{"name":"demo","path":"/tmp/fbx_demo"}'

# Create a collection, optionally with an initial item (atomic create+add)
curl -s -b /tmp/fb.cookie --noproxy '*' \
  -X POST "http://127.0.0.1:3000/api/agents/$AGENT_ID/collections" \
  -H 'Content-Type: application/json' \
  -d '{"name":"watchlist","item":{"root":"demo","path":"/reports/README.md"}}'

# Add / remove an item (PATCH deltas)
curl -s -b /tmp/fb.cookie --noproxy '*' \
  -X PATCH "http://127.0.0.1:3000/api/agents/$AGENT_ID/collections/watchlist" \
  -H 'Content-Type: application/json' \
  -d '{"item_add":{"root":"demo","path":"/reports/a.md"}}'
```

If the agent is offline, the Hub stores the update as pending and applies
it on reconnect (`state: "pending_agent_reconnect"`). A rejected update
(e.g. missing root path) becomes `config_error` / clears pending and
**never destroys the last known good state.** Collection mutations against
a legacy agent return `400 unsupported_feature`.

### Workspace Search via API

```bash
# Filename search (fd-like). Empty query lists names under the folder.
curl -s -b /tmp/fb.cookie --noproxy '*' \
  -X POST "http://127.0.0.1:3000/api/agents/$AGENT_ID/workspace-search" \
  -H 'Content-Type: application/json' \
  -d '{"mode":"find","root":"demo","path":"/","query":"REWIND","max_results":50}'

# Content search (rg-like regex). Optional extensions filter.
curl -s -b /tmp/fb.cookie --noproxy '*' \
  -X POST "http://127.0.0.1:3000/api/agents/$AGENT_ID/workspace-search" \
  -H 'Content-Type: application/json' \
  -d '{"mode":"content","root":"demo","path":"/reports","query":"TODO|FIXME","extensions":["md","rs"],"context":2,"ignore":["renv","venv","node_modules"],"max_depth":8}'
```

Optional body fields: `ignore` (folder-name list) and `max_depth`
(directory layers under `path`; omit/`0` = unlimited). Progress events
use SSE `phase: "search"`. Cancel with `POST /api/cancel` (and the same
`client_nonce` if you sent one). Only one search runs per agent at a
time; long trees are truncated by scan/result caps. Legacy agents
without `capabilities.workspace_search` return unsupported.

---

## 4. Frontend verification checklist

After a frontend change, the running Hub serves the new build, but the
**browser may be holding stale state**. Work through this in order:

1. **Hard refresh.** `Cmd+Shift+R` / `Ctrl+Shift+R`. Plain refresh can serve
   a cached JS bundle even when `index.html` is fresh.
2. **Check the served JS hash matches dist.** See §1 Step 1 — if the
   browser fetched a different hash than what's in `frontend/dist`, it hit a
   stale cache or the wrong Hub.
3. **Use a private/incognito window.** This sidesteps cached cookies, HSTS
   entries, service workers, and localStorage from previous sessions. If it
   works in incognito but not your normal window, the problem is browser
   state, not your code.
4. **Prefer `http://localhost:3000` over `http://127.0.0.1:3000`.** HSTS is
   keyed by hostname. Chrome/Edge/Firefox exempt `localhost` from HSTS;
   `127.0.0.1` is not always exempt. If you ever visited any HTTPS service
   on `127.0.0.1`, the browser may force-upgrade all `127.0.0.1` traffic to
   HTTPS — and the Hub only speaks HTTP.
5. **DevTools → Network tab.** Look for: red/failed requests, `(blocked)`
   or `(failed) net::ERR_...`, requests that went to `https://` when you
   typed `http://` (HSTS upgrade), 401s on `/api/*` (cookie not stored).
6. **DevTools → Application → Cookies.** After login, is `filebox_session_<suffix>`
   actually present with a non-empty value? If the login response set it
   but it is not here, a second Set-Cookie likely cleared it (this was a
   real bug — see §6).

---

## 5. Known traps (all bitten by these)

### Stale Hub process holding port 3000

**Symptom:** `failed to bind: Address already in use` when starting a Hub,
or you rebuild but behavior does not change.

A Hub started in a previous session (often daemonized, PPID=1) can outlive
the session that launched it. `cargo build` produces a new binary, but the
old process is still running the old code.

```bash
lsof -nP -iTCP:3000 -sTCP:LISTEN        # who holds the port?
ps -p <PID> -o pid,ppid,etime,command   # how long has it run? PPID 1 = orphaned
kill <PID>                              # then restart
```

**Before killing, identify the process.** Confirm it is actually a `hub`
binary and roughly how long it has run. Do not blindly `kill -9` whatever
holds the port.

### HSTS poisoning on `127.0.0.1`

**Symptom:** UI loads but every `/api/*` request fails; browser shows it
retried over `https://127.0.0.1:3000` which the Hub cannot serve.

The Hub historically emitted `Strict-Transport-Security` unconditionally,
even on plaintext HTTP. Browsers remembered it and force-upgraded
subsequent `http://` requests to `https://`. The Hub has no TLS listener,
so those requests die.

This is fixed in code (HSTS now gated on actual TLS), but a browser that
already cached the old HSTS will keep force-upgrading until the entry
expires or is cleared. Recovery:

- Use `http://localhost:3000` (different HSTS key, usually exempt).
- Or clear the HSTS entry: Chrome/Edge `chrome://net-internals/#hsts` →
  "Delete domain security policies" → `127.0.0.1`.
- Or use an incognito window.

### Session cookie cleared on login

**Symptom:** Login succeeds (Hub logs `login_success`), but every
subsequent `/api/*` is 401; UI shows empty data ("No agents connected").

The login handler once appended **two** `Set-Cookie` headers: the valid
session, followed by `filebox_session=; Max-Age=0` which immediately
erased it. Per RFC 6265 the second same-named cookie wins. This is fixed,
but the diagnostic holds: **after login, inspect DevTools cookies.** A
single login must set a surviving `filebox_session_<suffix>` (HttpOnly) and a
`filebox_csrf_<suffix>` (readable; required as `X-CSRF-Token` on API calls).
The suffix is an opaque 8-hex value from `/api/health` → `hub.cookie_suffix` (not the listen port).

### Proxy intercepting localhost

**Symptom:** Intermittent failures, weird headers (`Proxy-Connection`),
requests that worked one minute fail the next.

If `http_proxy`/`https_proxy`/`ALL_PROXY` is set in the shell, curl (and
sometimes the browser via system proxy) routes `127.0.0.1` through it.
Always use `--noproxy '*'` for curl probes. For the browser, ensure
`127.0.0.1` and `localhost` are in the no-proxy / bypass list.

### Agent connected to a different Hub

If you have ever run two Hubs (e.g. on 3000 and 3001), an agent's
persisted `agent_id` plus its `FILEBOX_AGENT_HUB` URL determine where it
lands. An agent showing "online" via one Hub's API does not mean it is
visible to the Hub the browser is hitting. Confirm the agent's Hub URL and
that the same Hub serves the browser.

---

## 6. Diagnostic decision tree

```
UI shows empty / error
        │
        ▼
   curl /api/health  ──fail──▶  Hub not running / wrong port / proxy.
        │                          Fix Hub bring-up (§1).
        ok
        │
        ▼
   login via curl, store cookie
        │
        ├─ login itself fails ──▶  Wrong creds / rate-limited.
        │                          Check dev defaults (§1).
        │
        ▼
   curl -b cookie /api/agents
        │
        ├─ 401 ───────────────▶  Cookie not stored → multiple Set-Cookie?
        │                          Check §5 "Session cookie cleared on login".
        │
        ├─ 200 but [] ────────▶  No agent connected. Start an agent (§1 Step 3),
        │                          confirm it registers in Hub logs.
        │
        ▼ 200 with agents
        │
   curl -b cookie /api/fs/list?...
        │
        ├─ fail ──────────────▶  Agent online but not serving path.
        │                          Check root exists, path inside root.
        │
        ▼ works
        │
   Backend is healthy. Problem is browser-side → §4 checklist
   (hard refresh, incognito, localhost vs 127.0.0.1, HSTS).
```

The discipline: **make curl work end-to-end first.** Only then investigate
the browser. Skipping straight to "let me re-read the React component"
burns time when the real cause is a poisoned HSTS cache or a stray
Set-Cookie.

---

## 7. Restart hygiene

- **Frontend-only change:** `vite build`. No restart. Hard-refresh browser.
- **Hub (Rust) change:** `cargo build --release -p filebox-hub`, then stop
  the old Hub (`kill <PID>`, wait for port release) and start the new one.
  Agents reconnect automatically within seconds.
- **Agent (Rust) change:** rebuild, stop old agent, start new. It re-registers
  with the same persisted `agent_id` (no duplicate entries — the Hub's
  abort-on-reregister handles this).
- **Never `kill -9` first.** Try `kill` (SIGTERM) and wait. The Hub and
  Agent both close WS connections cleanly on SIGTERM, which avoids spurious
  reconnect storms.

---

## 8. Office preview (optional LibreOffice)

Office preview is **off** unless the agent can run an external `soffice`.
The agent never bundles LibreOffice; point it at a user-installed binary
(rootless-friendly).

**Automated e2e (no real LibreOffice):** from the repo root run
`./scripts/e2e_office_preview.sh`. It builds debug hub/agent, starts them
with a fake `soffice`, and asserts capability, convert, virtual PDF/CSV raw
read, cache hit, pptx/xlsx, denylist, unsupported format, `agent_busy`,
cancel, and capability-off behavior.

### Configure the agent

```bash
# Absolute path to the soffice executable (preferred)
export FILEBOX_AGENT_SOFFICE="$HOME/opt/libreoffice/opt/libreoffice26.2/program/soffice"

# Or a directory containing soffice / program/soffice
# export FILEBOX_AGENT_SOFFICE_DIR="$HOME/opt/libreoffice/opt/libreoffice26.2/program"

# Optional knobs
# FILEBOX_AGENT_OFFICE_TIMEOUT_SECS=120
# FILEBOX_AGENT_OFFICE_MAX_SRC_BYTES=536870912
# FILEBOX_AGENT_OFFICE_MAX_PDF_BYTES=1073741824
# FILEBOX_AGENT_OFFICE_MAX_LOG_BYTES=8388608
# FILEBOX_AGENT_OFFICE_MAX_MEMORY_BYTES=2147483648 # resident process-tree bytes on Linux
# FILEBOX_AGENT_OFFICE_CACHE_BYTES=1073741824
```

`FILEBOX_AGENT_OFFICE_CACHE_BYTES` counts artifacts, metadata, manifests, and
empty-file entries and must fit one complete converted preview; otherwise
conversion fails safely with `office_cache_too_small`. Linux checks the active
LibreOffice process tree's resident memory against
`FILEBOX_AGENT_OFFICE_MAX_MEMORY_BYTES`; it does not use `RLIMIT_AS`, because
Impress commonly reserves much more virtual address space than resident
memory. The other process, output, timeout, and cleanup bounds remain portable.
Converted PDFs are checked for a complete header/trailer/xref before caching,
and a browser decode failure can force regeneration instead of reusing the
same artifact.

On successful probe (`soffice --headless --version`), the agent advertises
`capabilities.office_pdf_preview: true`. The UI Settings page has an
**Office preview** switch (browser `localStorage`, default on) to
disable conversion without removing LibreOffice.

There is no periodic Office monitor. Startup performs one bounded probe;
later checks happen only when a user requests a conversion. Removing Office
or making the configured binary non-executable mid-run yields a retryable
`office_unavailable` result without stopping the agent or blocking file
browsing and other preview types.

### Rootless install (no sudo)

**Debian/Ubuntu-style hosts** — download the official deb tarball, extract
packages into your home directory:

```bash
VERSION=26.2.5
PREFIX="$HOME/opt/libreoffice"
mkdir -p /tmp/lo-dl "$PREFIX" && cd /tmp/lo-dl
curl -L -O \
  "https://download.documentfoundation.org/libreoffice/stable/${VERSION}/deb/x86_64/LibreOffice_${VERSION}_Linux_x86-64_deb.tar.gz"
tar -xzf "LibreOffice_${VERSION}_Linux_x86-64_deb.tar.gz"
cd LibreOffice_*_Linux_x86-64_deb/DEBS
for deb in *.deb; do dpkg-deb -x "$deb" "$PREFIX"; done
ls "$PREFIX"/opt/libreoffice*/program/soffice
```

**Rocky / RHEL-style hosts** — same idea with the rpm tarball:

```bash
VERSION=26.2.5
PREFIX="$HOME/opt/libreoffice"
mkdir -p /tmp/lo-dl "$PREFIX" && cd /tmp/lo-dl
curl -L -O \
  "https://download.documentfoundation.org/libreoffice/stable/${VERSION}/rpm/x86_64/LibreOffice_${VERSION}_Linux_x86-64_rpm.tar.gz"
tar -xzf "LibreOffice_${VERSION}_Linux_x86-64_rpm.tar.gz"
cd LibreOffice_*_Linux_x86-64_rpm/RPMS
for rpm in *.rpm; do rpm2cpio "$rpm" | (cd "$PREFIX" && cpio -idm); done
ls "$PREFIX"/opt/libreoffice*/program/soffice
```

Do **not** use `sudo apt` / `sudo dnf` as the primary path for rootless agents.

### Curl probe

After login (cookie + CSRF) and with a connected agent that has the capability:

```bash
# Convert (long request; cancel via POST /api/cancel with returned/SSE req_id)
curl -sS -X POST "http://127.0.0.1:3000/api/agents/${AGENT_ID}/office-convert" \
  -H "Content-Type: application/json" -H "X-CSRF-Token: $CSRF" \
  -b "$COOKIE_JAR" \
  -d '{"root":"docs","path":"/report.docx"}'
# → { "req_id":"…", "cache_key":"<64-hex>", "size":…,
#     "outputs":[{"label":"Document","format":"pdf","cache_key":"…","size":…}],
#     "error":null }

# Read derived PDF (virtual path; same /api/file/raw as other files)
curl -sS -D- -o /tmp/out.pdf \
  "http://127.0.0.1:3000/api/file/raw?agent_id=${AGENT_ID}&root=docs&path=/.filebox/office-cache/${CACHE_KEY}.pdf" \
  -H "X-CSRF-Token: $CSRF" -b "$COOKIE_JAR"
```

Supported extensions: `doc`, `docx`, `docm`, `ppt`, `pptx`, `pptm`,
`xls`, `xlsx`, `xlsm`, `ods`. Spreadsheets return one CSV output per
worksheet; use each output's cache key with a `.csv` virtual path.

---

## 9. Quick reference

```bash
# One-shot: dev Hub + one agent + demo files
cd <repo>
( cd frontend && npx vite build )
FILEBOX_DEV_MODE=1 FILEBOX_FRONTEND_DIR="$(pwd)/frontend/dist" \
  RUST_LOG=info ./target/release/hub &
FILEBOX_AGENT_HUB="ws://127.0.0.1:3000" FILEBOX_AGENT_TOKEN="dev-token" \
  FILEBOX_AGENT_NAME="local" FILEBOX_ALLOW_INSECURE_HUB=1 \
  ./target/release/agent &

# Open http://localhost:3000  →  admin / dev-password
```

Env vars (verified):

| Var | Role |
|---|---|
| `FILEBOX_DEV_MODE` | Insecure local hub defaults |
| `FILEBOX_LISTEN_ADDR` | Hub bind address |
| `FILEBOX_FRONTEND_DIR` | Absolute path to `frontend/dist` |
| `FILEBOX_CONFIG_PATH` | Hub `hub.json` path |
| `FILEBOX_TRUST_XFF` | Trust `X-Forwarded-For` for login rate-limit IP |
| `FILEBOX_AGENT_HUB` | Agent hub URL (`ws://` needs insecure flag) |
| `FILEBOX_AGENT_TOKEN` | Agent auth token |
| `FILEBOX_AGENT_NAME` | Agent display name |
| `FILEBOX_AGENT_DATA_DIR` | Persisted `agent_state.json` directory |
| `FILEBOX_AGENT_CONFIG` | Agent toml path |
| `FILEBOX_ALLOW_INSECURE_HUB` | Allow plaintext `ws://` / `http://` hub |
| `FILEBOX_AGENT_STATS_TTL_SECS` | Sysinfo cache TTL (default 60) |
| `FILEBOX_AGENT_DIR_CACHE_RESTAT_COOLDOWN_MS` | Dir cache per-entry re-stat cooldown (default 2000; 0 = stat every hit) |
| `FILEBOX_AGENT_CONTENT_CACHE_BYTES` | In-memory whole-file `ContentCache` total budget |
| `FILEBOX_AGENT_CONTENT_CACHE_MAX_FILE_BYTES` | Max single file size eligible for `ContentCache` |
| `FILEBOX_AGENT_CONTENT_CACHE_RESTAT_COOLDOWN_MS` | `ContentCache` re-stat cooldown |
| `FILEBOX_AGENT_TEMP_DIR` | Base directory for Temp Upload scratch folder |
| `FILEBOX_AGENT_TEMP_UPLOAD_NAME` | Temp Upload folder name inside base directory |
| `FILEBOX_AGENT_PORT_FORWARD` | Set `off` / `false` / `0` to disable Web Port Forwarding |
| `FILEBOX_AGENT_TRUSTED_PORTS` | Loopback port allowlist for Web Port Forwarding (empty = deny all) |
| `FILEBOX_AGENT_SOFFICE` | Absolute path to LibreOffice `soffice` (enables Office preview) |
| `FILEBOX_AGENT_SOFFICE_DIR` | Directory containing `soffice` / `program/soffice` |
| `FILEBOX_AGENT_OFFICE_TIMEOUT_SECS` | Convert timeout (default 120) |
| `FILEBOX_AGENT_OFFICE_MAX_SRC_BYTES` | Max source Office file size |
| `FILEBOX_AGENT_OFFICE_MAX_PDF_BYTES` | Max combined derived output size (compatibility name) |
| `FILEBOX_AGENT_OFFICE_MAX_LOG_BYTES` | Max captured stdout/stderr per conversion |
| `FILEBOX_AGENT_OFFICE_MAX_MEMORY_BYTES` | LibreOffice resident process-tree limit on Linux |
| `FILEBOX_AGENT_OFFICE_CACHE_BYTES` | On-disk derived preview cache budget (LRU) |
| `FILEBOX_UPDATE_BASE_URL` | `--update` mirror base URL |
| `FILEBOX_ALLOW_INSECURE_UPDATE` | Allow `http://` update source |
| `FILEBOX_ALLOW_DOWNGRADE` | Allow updater downgrade |

## Shared-link pressure tests

The [Sessions WAN benchmark](../scripts/session-wan/README.md) runs isolated Hub and Agent processes behind a local TCP simulator. It measures file ranges and forwarded web traffic with jitter, packet loss and shared bandwidth limits.
