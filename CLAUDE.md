# CLAUDE.md

> **Local bring-up or debugging?** Read [`docs/local-debugging.md`](docs/local-debugging.md) first (stale processes, HSTS, cookies, proxy traps). Default discipline: make `curl` work end-to-end before blaming the frontend.

## What Filebox Is

**filebox** is a **read-only remote file browser with system monitoring**. Backend machines ("Agents") dial out to a central Hub over WSS; browsers talk only to the Hub over HTTPS — no public IP, inbound port, or port mapping on backend machines.

```text
Browser ──HTTPS──▶ Hub ◀──WSS (outbound)── Agent ──▶ local files + sysinfo
```

**Core priorities (what matters most):**
1. **Resilient, low-latency connectivity** — instant feel over flaky or high-latency networks; reconnects forever without duplicate entries or silent hangs.
2. **Fluid file browsing** — responsive directory listings, Explorer tree, workspace search, pins, and virtual collections with zero layout stutter.
3. **Fast, rich frontend previews** — snappy multi-tab previews (code, Markdown/KaTeX, Quarto/RMarkdown, Jupyter notebooks, PDF, HTML, CSV, Office, images) that preserve state cleanly.

## Hard Rules

- **No destructive git commands** (`git checkout --`, `git restore`, `git reset --hard`) without first showing `git diff` and getting explicit user confirmation. Undo targeted edits with the Edit tool.
- **Read-only by design.** Never add general file write/edit/delete/rename paths or arbitrary TCP/LAN proxying. Sanctioned exceptions only: the dedicated per-agent **Temp Upload** scratch folder and loopback-only **Web Port Forwarding**.
- **Frontend is the control surface.** Roots, pins, collections, and forwards are managed from the UI; CLI is bootstrap/recovery only.
- **Aesthetics & compactness first.** Keep buttons, fields, options, and panels compact and refined on every client. Do not enlarge controls or add hidden touch-target padding.
- **Styling & icons.** All UI tokens come from `frontend/src/theme.ts` (no hardcoded colors). Inline styles only (no CSS modules, no Tailwind). Custom 16×16 SVG icons only — **no emojis in the frontend**.
- **Reconnect forever & never freeze silently.** Long operations must show progress, support cancel, bound memory/queues, and report clear failed / stalled / retryable states (stalled = no progress, not slow).
- **No drive-by formatting.** Do not run `cargo fmt`, `rustfmt`, or Prettier unless explicitly asked.

## Core Architecture

Workspace crates (`Cargo.toml`): `protocol` (shared WS/JSON/binary wire types), `hub` (Axum + Tokio), `agent` (outbound WSS + local FS/sysinfo), `updater` (`--init-config`, `--update`), and `llm` (dormant, retained for AI Agents). Frontend lives in `frontend/` (React + TypeScript + Vite).

### 1. Connectivity, Streaming & Caching

Re-read `crates/agent/src/connection/` and `crates/hub/src/{ws/,agent_registry.rs}` before changing connection lifecycle.

- **Agent reconnect loop**: `CONNECT_TIMEOUT = 10s`, `WS_WRITE_TIMEOUT = 10s`, `NO_MESSAGE_TIMEOUT = 45s` (catches half-open sockets), `STABLE_CONNECTION_THRESHOLD = 30s` (resets backoff to 1s; flapping backs off exponentially up to 300s with jitter). Sends a clean `Close` frame when possible. Uses rustls `webpki-roots`.
- **Hub connection ownership**: per-connection `Arc<Notify>` aborts superseded sockets on re-register; `unregister` verifies `same_channel()` so stale connections never clobber a fresh one or emit spurious `agent_disconnected` SSE.
- **Fast file reads & listings**:
  - `FileChunk` streams files (agent never slurps whole files) and uses compact binary WS frames with opportunistic zstd compression (`capabilities.binary_file_chunks`).
  - `DirCache` (`crates/agent/src/dir_cache.rs`): mtime-keyed directory listing cache (cap 256, default 2s restat cooldown via `FILEBOX_AGENT_DIR_CACHE_RESTAT_COOLDOWN_MS`), cleared on root apply.
  - `ContentCache` (`crates/agent/src/content_cache.rs`): caches small files keyed by `(size, mtime)` to avoid repeated NFS/Lustre stalls.
  - `StatsCache` (`crates/agent/src/sysinfo.rs`): TTL-cached sysinfo (default 60s, `FILEBOX_AGENT_STATS_TTL_SECS`) with single-flight background `spawn_blocking` refresh so HPC boxes never stall the agent.
- **Control plane**: roots/pins (`ResourcesSetDesired`) and virtual collections (`CollectionsSetDesired`) apply atomically and non-destructively (bad updates keep last good state, surface `config_error` via SSE), coalesce when offline (last write wins), and use independent revisions. Hub global request body limit is 1 MiB.

### 2. Fluid File Browsing & Search

- **Persistent views**: `FileBrowser` and `ExplorerView` stay mounted across view switches (`filesViewHidden` uses `visibility: hidden` + off-flow positioning — never unmount, avoiding virtual-list reflow). Both share browse state persisted in `localStorage` with one-time ancestor fallback if a remembered folder vanished.
- **Shared primitives**: Files and Collections share `FileEntryList` / `WorkspaceSplit`.
- **Workspace Search**: in-process on the Agent (`ignore` + `regex`, no system `fd`/`rg`), one concurrent search per Agent, cancelable via `/api/cancel`, rendered as a floating window (desktop) or bottom sheet (mobile) that stays mounted when closed so long scans survive navigation.

### 3. Frontend Multi-Tab Previews

- **State & smoothness**: `PreviewWorkspace` + `usePreviewTabs` own desktop multi-tab (and mobile single-tab) state. `PreviewPane` is memoized — keep it memoized to avoid splitter-drag stutter. `PreviewErrorBoundary` isolates viewer crashes.
- **Pin = keep state** (`previewKeepAlive`):
  - Only the active tab is interactive.
  - Pinned inactive **HTML / PDF / Office** panes park offscreen (`opacity: 0`, `inert`, `aria-hidden`, capped at `MAX_DOM_PARKED` — **never** `display: none` or `visibility: hidden`, which breaks WebKit iframe repaint/scroll and causes bleed).
  - Pinned inactive **Image / Monaco / Markdown / CSV** panes unmount and restore state via `ViewerStateRegistry`. Unpinned inactive tabs mount nothing.
- **Lazy viewers & bundling**: `PdfPreview`, `TextPreview`, `MarkdownPreview`, `HtmlPreview`, `CsvPreview`, `ImagePreview`, `OfficePreview` are `React.lazy()`. Vite `manualChunks` splits only `react`, `markdown`, and `tiff` — **never** put Monaco in a manual chunk (keep it behind `TextPreview`'s lazy import).
- **Viewer highlights**:
  - **Code / Quarto / Notebooks**: read-only Monaco (`TextPreview`); `.ipynb` renders Markdown/code/outputs without running a kernel.
  - **Markdown**: sanitized HTML + local KaTeX math.
  - **PDF**: `react-pdf` + bundled `pdfjs-dist` worker, range requests honored.
  - **Image**: decoded-pixel downscale cap (max edge 8192 / ~16M px; GIF/SVG untouched), zoom/pan/rotate.
  - **HTML**: sandboxed `/api/preview/sessions` tokens with `<base>`/CSP/charset injection on navigation requests (capped at 64 MiB); `../` is a hard boundary.
  - **Office**: optional Agent-side LibreOffice conversion (`FILEBOX_AGENT_SOFFICE`).
  - **Long loads**: `LoadingOverlay` shows slow notice at 8s; never force-cancels.

## Security & Sanctioned Exceptions

- **Auth**: bcrypt passwords & agent tokens in `hub.json`; `HttpOnly; Secure; SameSite=Strict` session cookies + CSRF header; self-hosted SHA-256 login PoW (`crates/hub/src/pow.rs` must match `frontend/src/lib/pow.ts`); per-IP rate limits (PoW failures don't burn password budget); bounded JSONL login audit (`crates/hub/src/audit.rs`, never fails login).
- **Path safety & denylist**: every file request resolves root by name, normalizes/canonicalizes, verifies containment inside root, rejects `..` and symlink escapes, applies the sensitive denylist (`crates/protocol/src/denylist.rs` — `.git/`, `.ssh/`, `.env*`, keys, cloud creds, shell history, DBs), and opens read-only.
- **Temp Upload (Transfer)**: the Agent's **only** file-write path (`crates/agent/src/temp_store.rs`). Single-component filenames only, `O_NOFOLLOW` staging, atomic no-clobber `hard_link`, 0700/0600 perms, per-file & total quotas, never exposed as a browseable root.
- **Web Port Forwarding (`/_fwd/<agent>/<port>/`)**: loopback-only (`127.0.0.1`, then `::1`) over muxed data tunnels (`tunnel_mux`), gated by `capabilities.port_forward` (`FILEBOX_AGENT_PORT_FORWARD=off` kill switch) and Agent-local `trusted_ports` / `FILEBOX_AGENT_TRUSTED_PORTS` (deny-all when empty; never advertised to Hub). Forwarded apps share the Hub origin — **trusted apps only**.
- **Out of scope**: general file writes/deletes, remote desktop, remote terminal (removed), arbitrary TCP/LAN proxying, WebDAV/sync, multi-tenant RBAC.

## AI Agents (Herdr TUI & herdr-core / `hc` — Disabled, Code Retained)

> **Status: Completely disabled/shielded on the user and frontend sides; all code retained in-tree.**
> Filebox does not currently plan to ship this feature, so users and the frontend must have **zero awareness** of it (no sidebar entry, no Settings toggle/selector, no banners/polling, no HTTP routes, no `capabilities.ai_agents` JSON, no SSE events, no `--init-llm` CLI flag, no startup probing/logs). **Do not delete the retained code, tests, or docs** (`docs/herdr-*.md`, `docs/hc-compatibility.md`, `docs/llm-providers.md`), and **do not re-expose it without explicit sign-off**.

**Compile-time switches (all `false`):**
- **Frontend**: `AI_AGENTS_ENABLED` in `frontend/src/lib/features.ts` — hides sidebar nav, `AiAgentsView` / `AiAgentsSetup`, `AiAgentsIntroduction`, `AiAgentAttention`, the **Coding agents** Settings card (`AgentSettings.tsx`), and disables `useAiAgentAttention` background polling.
- **Hub**: `AI_AGENTS_FEATURE_ENABLED` in `crates/hub/src/ai_agents_proxy.rs` — unmounts `/api/agents/{id}/ai-agents*`, omits `capabilities.ai_agents` from `/api/agents` JSON, suppresses `ai_agent_settings_updated` SSE, silences prompt-review startup logs (existing `hub.json` configs still parse), and hides the `hub --init-llm` hint.
- **Updater CLI**: `INIT_LLM_ENABLED` in `crates/updater/src/lib.rs` — hides and rejects `hub --init-llm`.
- **Agent**: `AI_AGENTS_FEATURE_ENABLED` in `crates/agent/src/ai_agents/mod.rs` — skips env checks and `herdr`/`hc` probing on startup, omits `capabilities.ai_agents` on `Register`, and rejects incoming AI Agent messages with `ai_agents_disabled`.

To re-enable in the future, set these four constants to `true` and consult `docs/herdr-compatibility.md`, `docs/hc-compatibility.md`, and `docs/llm-providers.md`.

## Build & Local Dev

- **Rust ≥ 1.85** required (`edition2024` deps; run `rustup default stable` if an older toolchain fails).
- **Build frontend before Hub** (Hub serves `frontend/dist` from disk):
  ```bash
  cd frontend && npm install && npm run build && cd ..
  cargo build
  ```
- **Quick dev bring-up** (no config files; login `admin` / `dev-password`; visit `http://localhost:3000`):
  - Hub: `FILEBOX_DEV_MODE=1 FILEBOX_FRONTEND_DIR="$(pwd)/frontend/dist" ./target/debug/hub`
  - Agent: `FILEBOX_AGENT_HUB=ws://127.0.0.1:3000 FILEBOX_AGENT_TOKEN=dev-token FILEBOX_ALLOW_INSECURE_HUB=1 FILEBOX_AGENT_DATA_DIR=/tmp/fb-agent ./target/debug/agent`
- **Behind nginx**: proxy to `127.0.0.1:3000`, enable WebSocket `Upgrade`/`Connection`, disable `proxy_buffering`/`proxy_cache` (SSE), forward `X-Forwarded-For` and `X-Forwarded-Proto`.
