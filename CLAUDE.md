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
- **UI design blacklist (never do these):**
  - **No forced all-caps UI labels** (`textTransform: 'uppercase'` / shouting ALL CAPS on section headers, column headers, popovers, field labels, or status tags). Use natural Sentence/Title case; preserve uppercase only for genuine acronyms and file-type badges (`PDF`, `CSV`, `CPU`, `IP`, etc.).
  - **No middot (`·` / ` · `) separators** in UI text or metadata strings. Separate items with layout spacing (`gap`), commas, parentheses, slashes, or subtle hairline dividers instead.
- **Reconnect forever & never freeze silently.** Long operations must show progress, support cancel, bound memory/queues, and report clear failed / stalled / retryable states (stalled = no progress, not slow).
- **No drive-by formatting.** Do not run `cargo fmt`, `rustfmt`, or Prettier unless explicitly asked.

## Core Architecture

Workspace crates (`Cargo.toml`): `protocol` (shared WS/JSON/binary wire types), `hub` (Axum + Tokio), `agent` (outbound WSS + local FS/sysinfo), and `updater` (`--init-config`, `--update`). Frontend lives in `frontend/` (React + TypeScript + Vite).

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

- **State & smoothness**: `PreviewController` owns each Agent's tabs and panes. `PreviewWorkspace` shows up to two panes, or just the focused pane on narrow screens. `PreviewPane` is memoized — keep it memoized to avoid splitter-drag stutter. `PreviewErrorBoundary` isolates viewer crashes.
- **Automatic retention** (`PreviewHost` and `previewKeepAlive`)
  - Only the selected tab in each visible pane is interactive. Arrow browsing reuses a temporary tab and leaves regular tabs intact.
  - Inactive **HTML / notebooks / PDF / Office** viewers park offscreen (`opacity: 0`, `inert`, `aria-hidden`, capped at `MAX_DOM_PARKED` across both panes or one on narrow screens). Prioritize sandboxed frames, then recently used viewers. **Never** use `display: none` or `visibility: hidden` for parked viewers, which breaks WebKit iframe repaint/scroll and causes bleed.
  - Inactive **Image / Monaco / Markdown / CSV** viewers unmount. `ReadingStore` tracks reading positions by tab and `ResourceStore` shares file data within a memory budget.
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



## Session Manager Extraction & Upstream Sync

- **Source Commit Field (canonical pinned commit; update on every sync)**: commit = **60e977cdca622636e9b0a7400de2b8a85625a070**, version = **4.0.67**.
- **Pinned upstream**: https://github.com/farion1231/cc-switch (branch main), version **4.0.67**, commit **60e977cdca622636e9b0a7400de2b8a85625a070**.
- **Locations**:
  - Backend: crates/session_manager ([lib] name = session_manager, package filebox-session-manager); custom wire DTOs in crates/protocol/src/session_manager.rs. Port notes and file map: crates/session_manager/README.md.
  - Frontend: frontend/src/components/session_manager (mounted lazily via React.lazy in frontend/src/app/WorkspaceContent.tsx behind the capability-gated sidebar Sessions view and frontend/src/app/SessionManagerView.tsx; never imported directly by App.tsx). Port notes and file map: frontend/src/components/session_manager/README.md.
- **Local AGENTS.md files (read before editing or syncing)**: [crates/session_manager/AGENTS.md](crates/session_manager/AGENTS.md) and [frontend/src/components/session_manager/AGENTS.md](frontend/src/components/session_manager/AGENTS.md) hold the directory-specific design rationale and user-authorized exceptions (including keeping upstream middot separators in the ported UI). Sync updates must update the Source baseline lines of these two local AGENTS.md files as well.
- **Provenance headers**: every file in those two module trees starts with a header noting cc-switch version 4.0.67 (or current synced version) and the full commit hash. Keep and update this header on sync.
- **<FILEBOX_SPECIFIC_CODE> markers**: filebox modifications, replacements, and deletions are enclosed in paired markers containing <FILEBOX_SPECIFIC_CODE> (// comments, /* */ inline comments, or JSX comment braces). Deletion markers state exactly what upstream code was removed. Unmarked code corresponds to upstream source for diffing.
- **Sync invariants (never regress during sync)**:
  - Storage is filebox storage only: never reintroduce ~/.cc-switch, cc-switch settings.json, CC_SWITCH_* env overrides, or cc-switch.* localStorage. Module storage lives under filebox Agent data_dir/session_manager/ (FILEBOX_AGENT_DATA_DIR or dirs::data_local_dir()/filebox, matching crates/agent/src/config.rs); browser keys use filebox.*. Native AI CLI history dirs (~/.claude, ~/.codex, ~/.dsh, etc.) are read-only data sources only.
  - No Tauri: no tauri::, #[tauri::command], @tauri-apps/*, Channel, or invoke. Use custom filebox_protocol::session_manager DTOs, SessionManagerService (Rust), and SessionManagerTransport (frontend).
  - Read-only Agent safety: never re-enable session file deletion or launching a session in an external terminal/app. Public delete entry points and write hooks stay disabled.
  - English UI strings only: no zh.json or Chinese defaultValue literals. Chinese code comments may remain. Per explicit user decision, keep upstream middot (·) separators inside this ported UI unchanged to avoid sync noise.
  - Frontend dependency trimming: never add Tailwind, Radix UI (@radix-ui/*), TanStack Query/Virtual (@tanstack/*), lucide-react, react-i18next, @codemirror/lang-markdown, or @tauri-apps/* to frontend/package.json or imports. Use inline styles from theme.ts, local ui/ primitives, local queryRuntime.ts / virtualizer.ts, local SVG icons.tsx, local i18n.ts, and existing react-markdown. Module is integrated only through React.lazy in WorkspaceContent.tsx (plus scoped [data-session-manager-host] button reset in frontend/src/index.css and session_manager exposure in Hub AgentCapabilitiesInfo) so Vite splits it into an on-demand chunk and keeps it out of App.tsx and the main bundle.
- **Sync workflow and commit update rule**:
  1. Diff upstream between the commit in Source Commit Field above and the new target commit, path by path (compare against _reference or upstream at those two revisions).
  2. Merge upstream changes outside <FILEBOX_SPECIFIC_CODE> markers; keep filebox replacements inside markers. For deletion markers, review upstream edits to the deleted item and decide whether the surviving replacement needs updating.
  3. **After every sync, update commit and version everywhere in the same change**: update (a) Source Commit Field above, (b) the top header of every file in crates/session_manager and frontend/src/components/session_manager, and (c) both README.md files (line 1 HTML comment and Source/版本 section).
  4. Verify: cargo check -p filebox-session-manager, cargo test -p filebox-session-manager, and in frontend/ run npx tsc --noEmit -p tsconfig.app.json, targeted vitest, and npm run build.
