# Changelog

All notable changes to filebox are listed here. Dates are UTC.

## v5.0.0

### SSH reverse tunnels
- Added fault-isolated Hub-initiated SSH reverse tunnels (`ssh_hosts` in `hub.json`) that run alongside direct outbound Agents with no mode switch. Each host alias runs in its own isolated task, references explicit entries in `~/.ssh/config`, and reconnects forever with gentle 10s–60s randomized backoff. (#183, #184, #187, #188)
- Added explicit remote forwarding decoupled from `listen_addr` with no hidden default port: recommend private Unix domain sockets (`remote_socket` / `ssh_tunnel_socket`) with safe post-bind-failure stale-socket recovery and `0700` parent directory creation, and retain compatible TCP port forwarding (`remote_port` / `ssh_tunnel_port`, mutually exclusive). (#185, #186, #189)
- Agent configs using `ssh_tunnel_socket` or `ssh_tunnel_port` no longer need `hub`, `ws://`, `127.0.0.1`, or `FILEBOX_ALLOW_INSECURE_HUB=1`; literal loopback URLs are also exempted. (#185, #189)

### Web port forwarding
- Disabled QUIC by default so Web forwards use pure WSS unless explicitly enabled on the Hub via `FILEBOX_QUIC_LISTEN_ADDR` (`on`/`true`/`1` or an explicit socket address). (#182, #184)
- Eliminated pure-WSS standby 2× bulk duplication, skipped spurious `write_path` wakeups on incoming pure ACKs, made Agent QUIC dialer allocation opt-in via `TunnelStart.quic` for instant fail-fast on `wss://`, and scaled BDP window auto-tuning (`1 MiB → 4 MiB`) and 25% `WindowUpdate` cadence for high-RTT links such as 2000ms RTT. (#190)

### Sessions
- Stopped passive background SQLite FTS sync on view mount, list refresh, session open, or status polling; added single-flight transcript parsing, bounded retries, deterministic pre-header budgets, and Kimi protocol 1.5 loop wire support. (#181)

### Upgrade notes
- Upgrade Hub and Agents together to benefit from `TunnelStart.quic` and high-RTT BDP window scaling; older peers remain wire-compatible.
- Existing configuration files keep working unchanged. Each remote `remote_socket` path must only be used by a single Hub instance, and should reside in a private user-owned directory (not `/tmp`).

## v4.0.0

### Sessions
- Browse read-only session histories, search indexed conversations and page through long transcripts. Background indexing can resume after an interruption. Sessions use separate connections so a slow scan does not block file previews or port forwarding. (#178)

### Web port forwarding
- Keep the local application connection open during temporary data-path failures. Filebox replays unacknowledged data within bounded memory and time limits. (#179)
- Use QUIC alongside WSS for Web forwards. Each application connection has independent ordering, flow control and recovery. Streaming apps can keep receiving updates while another transfer stalls. (#180)

### Upgrade notes
- Upgrade the Hub and Agents together for forwarding protocol v3, then reload the web app. Existing configuration files require no changes.
- WSS remains required for authentication. QUIC uses UDP 443 by default and needs a direct UDP route or UDP forwarding to the Hub. When UDP is unavailable, Filebox continues over WSS.
- Recovery requires both processes and the original application sockets to stay alive. An application timeout or process restart can end the session.

## v3.9.7

### Fixed
- Returning to a Word, PowerPoint or Excel preview checks the original document. Unchanged files no longer trigger a warning about the converted copy, and a changed document shows one Reload button per pane. (#177)
- Large previews keep their confirmation prompt when you switch tabs. Filebox checks the size again when you confirm and stops a download if it grows past the allowed size. (#177)

### Upgrade notes
- Update the Hub's bundled frontend and reload the web app. These fixes require no Agent update.

## v3.9.6

### Fixed
- After an Agent reconnects, unchanged HTML reports and notebooks keep their scroll position and form inputs when read access is confirmed. Interrupted previews recover automatically, and cancelled checks stay cancelled until you retry. (#176)
- A missed Agent status update no longer restarts a loading preview or replaces a document you are reading. (#176)
- The Agent reopens files to verify read access after a reconnect, even when the metadata is unchanged. If access is denied, Filebox closes the affected previews in both panes and in the background. (#176)

### Upgrade notes
- Update both the Hub and the Agent, then reload the web app. Older Agents can reuse cached data during the read access check.

## v3.9.5

### Ports
- **Before upgrading the Agent**, replace `trusted_ports = "all"` or equivalent ranges with the specific Web ports you need. The Agent rejects full coverage at startup. An empty list authorizes no Web ports.
- `port_forward` controls Web forwarding only. Switchboard checks both endpoints against the Agent-local Web policy. Saved Web entries no longer supply shortcuts or block ports after authorization is withdrawn.
- Switchboard restores only the wiring in `agent_state.json`. Agents without that section start with an empty board. Recreate any required outlets after upgrading. Update the Agent for enforcement and reload the updated Hub UI.

### Frontend
- Preview hints disappear after four seconds. This covers rebuilt or expired HTML and notebook previews, shortened PDFs, and search results that point past the last line. (#175)
- The Activity header now matches Settings and stays visible while you scroll through traffic and connections. (#175)

## v3.9.0

### Added
- Compare files or read two parts of one document side by side. Drag tabs within and between panes, filter open tabs, reopen recently closed tabs, open in the background or enable temporary previews.
- Opt into **Restore after reload** in **Tab actions → Preview options**. The Hub provides a public login identifier on authenticated Agent lists. Older Hubs support in-memory layouts only.
- View live traffic, connected browsers and Agents, and up to 24 hours of traffic history in **Hub → Activity**. (#172)
- Reserve a fixed loopback port on an Agent in **Ports → Switchboard**. Switch its target without interrupting existing local connections. (#171)

### Changed
- Keep separate layouts and reading positions for each Agent. Press `Esc` on desktop or Back on mobile to hide previews and keep your tabs. Arrow-key browsing reuses a temporary tab and leaves regular tabs open.
- Share in-flight reads and cached file data across panes, preserve the existing document on recoverable refresh failures, and remove affected views when access is revoked. Navigate to search hits in the existing code viewer.
- Automatically keep sandboxed reports and recently used PDF and Office viewers open in the background. Both panes share a limit of three inactive viewers on desktop and one on narrow screens. A discarded or expired sandbox can lose its internal position.
- Align mobile form fields, selectors and actions across the app. (#171)

### Fixed
- Dismissing the mobile row actions or collection picker by tapping the backdrop no longer activates the file underneath. (#170)

### Removed
- Removed manual preview tab pinning. Previously pinned previews reopen as regular tabs. File and folder pins are unchanged.

### Upgrade notes
- Upgrade the Hub and its bundled frontend together, then reload existing browser tabs. Upgrade each Agent where you want to use Switchboard.

## v3.8.0

### Added
- Single-host persistent preview workbench across `Files`, `Explorer`, and `Collections` with focus-preview expansion, direct-DOM splitter dragging, and WebKit-safe offscreen parking so active and pinned tabs stay alive across view switches. (#169)
- Unified touch and desktop row actions (`FileRowActionMenu`) with touch long-press, right-click menu, trailing action trigger, and a mobile bottom-sheet `CollectionPicker`. (#168)

### Changed
- Redesign `Ports` and `Transfer` views on the unified card layout, polish preview headers and toolbars, and standardize UI typography across the frontend. (#169)
- Remove raw HTML source mode from `HtmlPreview` to avoid browser stalls on large HTML reports with embedded base64 images. (#169)

### Upgrade notes
- Upgrade the Hub and its bundled frontend together, then reload existing browser tabs. Agents running v3.7.0 do not require an update.

## v3.7.0

### Security
- Harden request URL handling: upgrade `url` to 2.5.9 and only pass http(s) URLs to `Url::origin()` (fixes an unauthenticated nested-`blob:` Referer stack overflow).
- Update `webpki-roots` to 1.0.12 (removes a distrusted emSign trust root) and `serde_json` to 1.0.157 (fixes a `RawValue` depth-limit bypass).
- Verify login passwords on a blocking thread after copying the hash under a short read lock; remove the credential-mirroring CORS layer; cap access-token path length to 4096 bytes. (#167)

### Changed
- Split the frontend workspace into focused components and hooks, keeping mounted views across layout changes. (#166)
- Harden session renewal, Agent reconnect handling, Transfer registration binding, and SSE/directory reconciliation; add browser CI and regression tests.

### Upgrade notes
- Upgrade the Hub, frontend and Agent together, then reload existing tabs. Session renewal uses a dedicated endpoint. Legacy unversioned Transfer writes return HTTP 428 and stale targets return HTTP 412; the new frontend keeps Transfer read-only on older Hubs. After a reconnect, verify the original folder before resubmitting interrupted uploads.

## v3.6.6

### Fixed
- Ask Nginx and OpenResty to disable response buffering for forwarded server-sent events (SSE). This fixes live messages that only appeared after refreshing the page when a proxy buffered the stream.

### Upgrade notes
- Upgrade the Hub and its bundled frontend. No Agent update is required. If your proxy ignores `X-Accel-Buffering`, set `proxy_buffering off` in the location that handles `/_fwd/`.

## v3.6.5

### Added
- In Ports, choose **Compatibility (SPA)** for forwarded web apps that show “Not Found” under the forwarding path. The browser remembers the choice for each Agent and port. Standard mode remains the default. (#164)

### Fixed
- Stabilize scrolling in the Explorer tree and keep the current folder in sync when switching between Explorer and Files. (#163)

### Upgrade notes
- Upgrade the Hub and its bundled frontend together. Agents running v3.6.0 can keep their current version.

## v3.6.0

### Security
- Update rustls and rustls-webpki for TLS connections and DOMPurify for browser previews. Patch the affected frontend and documentation build dependencies.

### Removed
- Remove the retired AI Agents integration (Herdr and hc), including Hub prompt review and the LLM configuration command. File browsing and system monitoring continue to use the standard filebox Agent.

### Upgrade notes
- No migration is required. The Agent drops obsolete settings when it saves `agent_state.json`. If you plan to roll back to v3.2.0, back up this file before upgrading or set `FILEBOX_AGENT_AI_AGENTS_ENABLED=0` before restarting that older Agent. In v3.2.0 the integration defaults to enabled when the setting is absent.

## v3.5.7

### Added
- **Mobile PWA installability & cross-platform install guides** — add a security-hardened manifest (`icon-192.png`, `icon-512.png`, `icon-maskable-192.png`, `icon-maskable-512.png`, `apple-touch-icon.png`) and minimal offline-fallback Service Worker (`/sw.js` caching only `/offline.html`, never touching `/api/*`, `/ws/*`, `/_fwd/*`, or bundles). Surface native one-tap install prompts on supported browsers and tailored 2-step manual guides for Android Firefox, Chinese OEM/HarmonyOS browsers, WeChat/Feishu/DingTalk in-app WebViews, and iOS Safari.
- **Edge-dockable port-forward `Back` button** — inject a closed-Shadow-DOM, CSP/Trusted-Types-safe draggable `Back` pill on top-level `/_fwd/*` pages with `no-referrer` return to `/`, vertical/horizontal safe-area avoidance, `blur`/`visibilitychange` drag cleanup, and DOM detachment self-healing.
- **Android system Back gesture support** — intercept hardware/edge-swipe Back on mobile to close stacked overlays (dialogs, search sheet, sidebar drawer, full-screen preview) cleanly before exiting the PWA.

### Fixed
- **Stale cached frontend detection & reload** — compare `/api/health` against the build-time `package.json` version so cached PWA bundles detect newer Hubs immediately, revalidate `/` + SW registration before reloading, and auto-recover once from stale lazy-chunk `vite:preloadError` 404s.
- **Mobile background & standalone resilience** — reopen stale half-open SSE connections after ≥45s background sleep or network recovery, refresh health on `online`, prevent Android pinch-zoom viewport collapse and iOS input auto-zoom, and serve mobile-friendly `Back to filebox` HTML error pages for document `403`/`404`/`502`/`504` responses on forwarded ports.

## v3.5.5

### Performance
- **Switch `hub` and `agent` to `mimalloc` (`v0.1.52`, mimalloc v3.3.2 with `no_thp`)** — replace the default system/musl allocator with `mimalloc`'s lock-free thread-local heap allocator to eliminate musl `mallocng` global-lock contention and lock-holder preemption stalls under Tokio work-stealing and CPU-oversubscribed hosts, while disabling Linux Transparent Huge Pages to keep daemon RSS predictable.

## v3.5.1

### Fixed
- **HTML preview 502 Bad Gateway on deep / UTF-8 paths** — scope document-mode preview `Content-Security-Policy` sources to the constant-size `<origin>/api/preview/<token>/` prefix (~1.3 KiB) instead of repeating the full percent-encoded directory path 10× (which exceeded nginx's default 4 KiB `proxy_buffer_size` on deep or Chinese directory paths). The injected `<base href>` still keeps the full directory URL and server-side directory containment is unchanged.
- **Raw file response header safety** — emit RFC 6266 / RFC 5987 `Content-Disposition` headers (`filename="..."` ASCII fallback + `filename*=UTF-8''...`, stripping all control characters) and reject invalid header characters in `ETag` generation so unusual filenames or timestamps never fail header construction.

## v3.5.0

### Added
- **Folder search mode** — add a parallel **Folders** option alongside **Files** and **Content** in Workspace Search (both desktop floating window and mobile bottom sheet). Supports matching folder names and relative path fragments (e.g. `results/exp1`), sorts results shallow-first, opens folder hits directly in Files / Explorer, and gates rolling upgrades via `capabilities.workspace_search_folders`.

### Performance
- **Parallel workspace search & faster filtering** — switch workspace search to true multi-threaded `ignore::WalkBuilder::build_parallel()` (bounded to `2..=4` threads), skip non-directories immediately in folder mode, remove per-entry `is_private_config` stat/canonicalize overhead during walking, and rewrite `denylist::is_denied` to a zero-allocation single-pass component check.

### Changed
- **Visual refresh** — adopt the whale mascot logo and sapphire blue theme across the frontend, and refresh documentation for v3.5.0.

## v3.3.0

### Performance
- **Multiplexed forwarding tunnels** — add multi-lane muxed WebSocket data tunnels with fair scheduling and streaming browser compression for smoother forwarded web apps on weak/high-latency networks.
- **Pipelined binary zstd file reads** — stream file chunks over compact binary WebSocket frames with opportunistic zstd compression and optimized WS/disk paths for faster browsing and previews.

### Changed
- **Ports UI polish** — align Ports view layout with Transfer, add a clear security notice, and fix view issues.
- **Repository migration** — migrate GitHub repository and documentation URLs to `4staying/filebox`.
- **AI Agents disabled** — shield the AI Agents (Herdr TUI & herdr-core / `hc`) integration end-to-end across frontend, Hub, Agent, and CLI while retaining the implementation in-tree.

## v3.2.0

### Fixed
- **Forwarding apps with localhost checks** — forwarded services now receive loopback Host/Origin/Referer so apps that reject non-local hosts (e.g. DeepSeek Harness API and WebSocket) work; the Hub recovers the browser's scheme and port from a same-hostname Origin/Referer, so no `X-Forwarded-Proto` or other reverse-proxy configuration is needed.

### Changed
- **hc colored snapshots** — display read-only terminal snapshots with colors and text emphasis; plain reads and prompt-review context remain plain text.
- **hc agent detection** — automatically include local live terminals with a non-empty OSC 7501 `status.app`, using hc terminal names; labels no longer opt terminals in or override names.

## v3.1.5

### Breaking changes
- **Agent-local trusted ports** — Web forwarding now denies all ports by default. Existing forwards stop working until their ports are listed in Agent `trusted_ports` (`agent.toml`) or `FILEBOX_AGENT_TRUSTED_PORTS` and the Agent is restarted. Accepts comma-separated ports and inclusive ranges; case-insensitive `all` is allowed but not recommended. The Agent rejects untrusted updates without losing saved forwards and refuses untrusted tunnels. The Hub never receives the allowed-port policy: Ports shows only saved forwards' trust flags, disables untrusted Open buttons, and relays Agent errors; refused forwards return 403. Upgrade Agent and Hub together: old Agents cannot enforce the policy, and missing per-forward trust flags are treated as untrusted.

### Fixed
- **Forwarding behind reverse proxies** — recover a stripped Hub port from a same-host, same-scheme Origin or forwarding-page Referer only with absent or same-origin fetch-site metadata so forwarded POSTs, WebSockets, upstream Host checks and URL rewriting work on non-443 listeners. Document navigations without a usable recovery source reload once before contacting the app to preserve Host-bound login cookies, including links from another port. Nginx examples now preserve the original Host port.

## v3.1.0

### Added
- **Ports base paths and transport** — opt into **App uses this base path** for preconfigured apps (`keep_prefix`, default off), copy the prefix from Ports, reuse idle upstream connections, queue busy tunnels, and close active forwards on logout, expiry, deletion or Agent disconnect.
- **Ports** — manage multiple loopback web forwards per Agent, open or copy `/_fwd/<agent>/<port>/` links without app base-path setup, and sync offline changes on reconnect. Disable with `FILEBOX_AGENT_PORT_FORWARD=off` or `port_forward = false` in `agent.toml`.

### Fixed
- **Forwarded web compatibility** — rewrite app URLs and cookies, stream compressed HTML, support WebSockets and workers, authorize credentialless manifest fetches with short-lived session-bound tokens, and resume forwarded links after login. Superseded edits no longer report rejection, and successful forwards retries clear only forwards-owned configuration errors.

## v3.0.0

### Added
- **Experimental hc backend** — select **hc (experimental)** in Agent Settings to list and control local, live herdr-core coding-agent terminals. Operations target hc terminal IDs. The Herdr backend is unchanged. See `docs/hc-compatibility.md`.
- **AI Agents settings and onboarding** — per-Agent enable switch in Agent Settings, persisted in `agent_state.json`, with Setup, Intro and not-running states; `FILEBOX_AGENT_AI_AGENTS_ENABLED=0`/`1` at Agent startup overrides and locks the switch.
- **Prompt review state** — the AI Agents view shows whether Hub prompt review is on (with its model), off, or not configured.
- **Markdown math** — Markdown previews render math locally with KaTeX (no CDN): `$...$`, `$$...$$`, `\(...\)`, `\[...\]`, GitHub `` $`...`$ ``, fenced `math`/`latex`/`tex`/`katex` blocks and standalone LaTeX environments. Invalid TeX stays readable.
- **Third-party licenses in About** — browse the full license texts of bundled Rust and frontend dependencies (`scripts/gen_notice.sh about`).
- **LLM provider crate and reusable CLI wizard (`hub --init-llm`)** — add protocol-neutral Chat Completions, Responses, and Anthropic Messages support with multi-round tool calling, thinking, JSON mode, and named Hub providers.
- **AI Agents review context** — the Hub supplies recent target-window output to the review provider along with the prompt, so short confirmations can be judged against the proposed action. Context is bounded, sanitized, and treated as untrusted; unavailable output never bypasses review.
- **AI Agents prompt review** — hub.json LLM security review with Chat Completions, Responses, or Anthropic Messages protocols. By default, AI Agents prompts are disabled until review is configured and always fail closed on review errors; blocked prompts retain their browser drafts and show the review reason. A startup-only `FILEBOX_HUB_PROMPT_REVIEW_ENABLED=0` opt-out restores unreviewed relay. Status, reads and keys remain available.
- **Per-Agent AI Agents backend selection and features** — choose an automatically detected or explicit backend in Agent settings, or lock selection with `FILEBOX_AGENT_AI_AGENTS_BACKEND`. Capabilities advertise backend features, and commands plus prompt-review context are bound to the active backend so stale requests cannot be rerouted after a switch.

### Removed
- **Remote Terminal** — the TOTP-guarded Terminal view, `agent --setup-terminal-2fa`, `terminal_totp_secret` / `FILEBOX_AGENT_TERMINAL_TOTP_SECRET`, and the terminal routes and WebSocket messages are gone. A leftover `terminal_totp_secret` in `agent.toml` is ignored.

### Changed
- **AI Agents UI refinement** — quiet icon controls, unified inline callouts, a compact list and composer, and short-viewport layouts that keep popovers and Send reachable.
- **AI Agents hard rename** — Herdr is now the first backend for the backend-neutral AI Agents view. Breaking interface changes: `FILEBOX_AGENT_HERDR_ENABLED` → `FILEBOX_AGENT_AI_AGENTS_ENABLED`; `agent_state.json` `herdr_enabled` → `ai_agents_enabled` (a saved `herdr_enabled: false` is carried over once as `ai_agents_enabled: false`; no other old names are read); `/api/agents/{id}/herdr[-settings]` → `/api/agents/{id}/ai-agents[/settings]`; WebSocket messages and the capability field are renamed. Upgrade Hub and Agent together.

### Fixed
- **Transfer scrolling** — the Transfer view scrolls when the temp folder lists more files than fit on one screen; the file list no longer shrinks and clips its rows.
- **Transfer download** — the download button in Transfer works again; the Hub now mints file download tokens for the Transfer folder instead of rejecting it as an unavailable root.

## v2.7.1

### Fixed
- **Agent contention on shared many-core hosts** — use two Tokio async workers and disable sysinfo's all-core Rayon scans. Monitoring runs serially off the async workers; file I/O retains its separate blocking pool so slow files do not occupy the communication workers. This is a parallelism limit, not a process-wide CPU quota or CPU affinity policy.
- **Stats responsiveness during refresh** — keep the published snapshot separate from the process collector lock so stale stats return immediately during slow refreshes. Coalesce cold requests and reset the background-refresh flag even if the collector panics.

## v2.7.0

### Fixed
- **Herdr pane targeting** — output reads and input use the same pane id; queued operations and late responses cannot cross into a replacement window with a reused name. Shortcut profiles reset when the pane or agent kind changes.
- **Herdr cancellation** — Stop waiting also cancels follow-up output and status requests, immediately releases the composer, and leaves newer operations and other windows unaffected.
- **Herdr large output** — bounded CLI capture detects overflow and shows an explicit truncation marker without splitting UTF-8 characters.

### Improved
- **Herdr window discovery** — search names, agent kinds, directories and pane ids, filter by status, and identify windows with unsent drafts.
- **Herdr output reading** — keep snapshot time and refresh mode visible alongside status-change hints; copy the displayed snapshot or jump to its latest line locally, while automatic refresh preserves a scrolled-up reading position.
- **Herdr desktop and mobile controls** — bounded auto-growing prompts, recipient and disabled-send explanations, UTF-8 size-budget feedback, searchable shortcut profiles, 44px mobile settings rows, and short-viewport layouts with reachable Send controls and in-bounds shortcut panels.

## v2.6.0

### Fixed
- **Agent-side Herdr kill switch** — `FILEBOX_AGENT_HERDR_ENABLED=0` skips Herdr discovery and version probing, advertises no Herdr capability, and prevents CLI requests on that Agent. It overrides explicit executable paths. Removed the misleading browser enable/disable preference; the UI follows each Agent's reported capability, preserving other backends' requests and reminders.
- **Herdr window identity and cancellation** — stopping a prompt wait no longer cancels another window's read. Replacement panes do not inherit drafts or dismissed reminders, and late input responses cannot update a replacement pane. Input addresses the original pane when its id is available.

## v2.5.0

### Improved
- **Terminal visual consistency** — session actions and terminal controls now use the same compact, light SVG toolbar style as the file browser. Desktop auxiliary keys stay collapsed until requested; phones use one horizontally scrollable row with compact 28px controls, instead of two stretched rows. Text entry and connection notices use the shared light surfaces.
- **Herdr workspace layout** — one compact window header, a quiet window list, and an integrated message composer match the existing Filebox controls. Secondary display options and disable controls live in Settings; additional remote keys use a dismissible keyboard panel. Removed the remote-scroll button and unsupported navigation presets.
- **Herdr refresh cadence** — output refreshes every minute, independently per window, while status checks stay at 30 seconds. Manual refresh reads the latest snapshot and moves only the local output view to its end.

## v2.4.0

### Improved
- **Herdr refresh controls** — each coding window can refresh manually or hourly, with an independent auto-refresh switch and a bounded snapshot cache. Status checks run every 30 seconds; completion changes show a refresh hint. A bounded priority queue keeps other windows responsive during prompt waits, and slow reads can be cancelled.
- **Herdr latest screen and shortcuts** — ordinary refresh reads the bottom-buffer detection snapshot without moving the remote viewport; explicit shortcuts read the visible screen afterward. Added pi, Claude Code CLI and Codex CLI presets, including remote Ctrl+End. Herdr v0.9.5 does not parse navigation keys such as Ctrl+End: Filebox reports this clearly and includes an optional upstream source patch, which is not automatically installed.
- **Herdr enable switch** — Settings and the panel can disable controls, background checks and reminders in this browser without stopping running coding agents. Unstarted Herdr no longer generates repeated unavailable reminders.
- **Terminal touch scrolling** — finger swipes now move xterm's custom history viewport. Scroll work is coalesced to one animation-frame update, with bounded local momentum and reduced-motion support; terminal applications use the existing wheel path without remote-input momentum. Viewport updates and unchanged PTY resizes are deduplicated.
- **Mobile terminal** — compact, scrollable session controls; touch-sized auxiliary keys in portrait and landscape; explicit keyboard show/hide and jump-to-latest controls. Focus mode follows the visible viewport above the soft keyboard without recreating the shell connection. Native text entry supports IME composition and bounded paste, preserving drafts on queue rejection; Insert does not append Enter. Disconnection reasons wrap, and returning from a suspended browser immediately checks for a stale connection before asking for a fresh code to resume.

### Fixed
- **Herdr replacement and storage failures** — cached output and pending reads are bound to pane identity, preventing a replacement with the same agent name from showing an old screen. Disabling Herdr still stops monitoring immediately when browser storage is full.

## v2.3.0

### Added
- **Herdr attention reminders** — while Filebox is open, status checks continue across browsing views and Herdr-capable backends. Questions/approvals, repeatedly unknown states, and unavailable status checks surface in a non-modal strip. Later dismisses one reminder; Close dismisses all current reminders completely, with no persistent banner. The same episode stays quiet across polling and view changes; View opens the relevant backend and agent. Unsupported interactions explicitly direct the user to Herdr. Checks only list status, with two requests at most, and reuse the visible Herdr panel's results.
- **Herdr sidebar** — when a Filebox Agent finds a local `herdr` CLI (`FILEBOX_AGENT_HERDR` or `PATH`), it advertises `capabilities.herdr` and the UI shows a **Herdr** workspace item. List live coding agents, read latest output, send a prompt, and tap Esc / Enter / Ctrl+C (and other allowlisted keys) for blocked approvals. Relayed as `POST /api/agents/{id}/herdr`; the Agent runs only `agent list` / `read` / `prompt` / `send-keys`. Hidden on backends without Herdr.

### Fixed
- **Herdr while an agent is working** — `agent read --lines` returns `agent_not_idle` for full-screen agents; Filebox retries the visible screen within the same deadline so latest output still loads. Prompts use Herdr v0.9.5's positional target/text contract, including leading dashes and multiline Unicode. `herdr --version` is time-bounded, and a timed-out CLI is killed with its process group. The sidebar no longer reports a stopped server for an unrelated error, and a background refresh no longer races Send into `agent_busy`.
- **Herdr agent switch** — a slow read for the previous agent can no longer paint under the newly selected header. Crossing the phone breakpoint no longer reloads the list. When a working agent becomes idle, the next refresh reads its finished transcript once. Output stays put if you have scrolled up.
- **Herdr compatibility and controls** — terminal output containing JSON stays intact; protocol mismatches and missing agents get specific errors. Optional `completion_seq` detects short turns between polls. Each agent keeps its own prompt draft; the UI checks the UTF-8 byte limit, shows refresh time, supports wrapping and jumping to latest output, and lets you stop waiting without automatically resending. Blocked agents show approval guidance with arrow and Shift+Tab keys; phone controls have larger tap targets.

## v2.2.0

### Fixed
- **Same-host different-port cookie collision** — session/CSRF cookie names carry an
  opaque 8-hex suffix (`filebox_session_<suffix>`, `filebox_csrf_<suffix>`, and
  `__Host-` variants) derived as `SHA-256(agent_token_hash || "|" || listen_port)[:8]`.
  The listen port is mixed into the hash so instances on different ports isolate
  cookies, but **never appears in the cookie name**. Frontend reads the suffix from
  `/api/health` (`hub.cookie_suffix`). Zero config; existing sessions need a fresh
  login after upgrade.
- **Pinned PDF overlay / pin host model** — a pinned PDF (and Office→PDF) tab no longer paints over the active preview after you switch away. PdfPreview no longer forces `visibility: visible` on its pages column. Pin semantics move toward **keep state, one active mount**: heavy viewers (HTML/PDF/Office) park offscreen in a capped DOM keep-alive; light viewers (image/Monaco/Markdown/CSV) unmount and restore from a viewer-state registry. Park style is always offscreen + `opacity: 0` (no `visibility:hidden`), so descendants cannot punch through into the active slot.
- **HTML preview self-contained Quarto/Pandoc CSS and module scripts** — document-mode CSP now allows `data:` on `script-src` and `style-src`, so embedded `data:text/css` stylesheets and `data:application/javascript` module scripts load inside the sandboxed preview (previously blocked, leaving unstyled default fonts). Network egress remains limited to the tokenized preview origin; `'unsafe-inline'` was already permitted.

### Added
- **Preview path → folder** — clicking the file path in the preview header navigates the left file browser to that file's containing directory (same jump used by search / pinned folders).
- **Jupyter notebook (`.ipynb`) preview** — Hub washes nbformat JSON into a self-contained HTML document and serves it through the existing sandboxed HTML preview session (markdown + code cells, stream/error text, png/jpeg/svg outputs). Mid-size png/jpeg outputs (decoded payload above ~350 KiB) get mild server-side recompression / downscale before embedding; payloads that remain above ~1.5 MiB are omitted with a note; raw HTML / widget / JS outputs are not rendered. Not an interactive Jupyter runtime.
- **Monaco preview for Quarto / R Markdown** — `.qmd`, `.rmd`, and `.rmarkdown` open in the read-only code viewer with a custom Monarch `quarto` language (YAML front matter, `{r}` / `{python}` / … fenced chunks embedding built-in highlighters, `:::` divs, inline `` `r` ``). Rich rendered Rmd remains a follow-up.

## v2.1.0

### Changed
- **Hub lifecycle and API boundaries** — WebSocket handshake, registration, session ownership, dispatch and state acknowledgements are separate modules; HTTP routing is split into middleware, session, access-token, preview, cancel, root and collection modules. File, preview, search, Office, upload and terminal-list requests share one cleanup guard, bound to their response channel and Agent generation.
- **File relay overhead** — incoming JSON is parsed once and file chunks avoid a redundant Hub-side base64 decode. Wire format and legacy byte-array compatibility are preserved.

### Fixed
- **Interrupted cancellation and slow audit storage** — congested Cancel deliveries continue after their HTTP/prefetch waiter is dropped, with bounded background admission and a 5s fallback targeting only the captured connection. Cancelled Office IDs are reserved before releasing admission locks. Terminal acknowledgements enqueue audit persistence on a bounded single-worker queue, preserving acknowledgement timestamps; slow disk no longer stalls terminal output or the Agent registry. Audit queue overflow emits a warning while the terminal remains usable.
- **Reconnect ordering and queued edits** — registration installs state before publishing its connected event and transfers old in-flight desired updates atomically. Stale cleanup/acknowledgements cannot overwrite or consume a newer queued edit; replay keeps desired pins until the matching acknowledgement. Rejected replay drops only its own queued state.
- **Hub stalls and cancellation** — Agent bcrypt verification runs off the async executor with four bounded jobs and no registry lock. Final HTTP replies cannot block Agent ingress or teardown. Shared cancellation has a 5s queue deadline and aborts only the captured transport on failure; upload chunks remain bound to their Begin generation with a 10s send deadline. Office tombstone checks avoid recursive registry reads when a writer is waiting. Missing or malformed Register no longer creates phantom Agents.

## v2.0.1

### Changed
- **Agent connection lifecycle** — persistent caches, resource state, PTYs/TOTP and global worker limits now belong to `AgentRuntime`; each `ConnectionSession` owns its queues, routing and async tasks. Handshake, dispatch and business handlers are separate modules. Normal shutdown and task cancellation both cancel connection work and detach its terminal attachments while preserving shells. Disconnect logs include a structured reason.

### Fixed
- **API error handling** — shared API errors accept unknown values safely and ignore inherited object keys when choosing a notice. Resource and collection responses use explicit types; all root and collection changes surface Agent rejection and disconnect errors even when the Hub returns HTTP 200, preserving retryability.
- **Upload and slow-resume regressions** — Hub splits arbitrary HTTP body frames into at most 512 KiB upload chunks, preserving offsets, tails and empty final frames; Agent rejection interrupts blocked relay sends. Upload congestion returns a stable `temp_upload_stalled` error with retryable HTTP 503 and a specific Transfer retry notice, including compatibility with earlier prefixed errors. Live terminal output and input confirmations wait behind progressing replay without a fixed total replay timeout; actual loss of replay progress and closed transports still detach.
- **Shared-channel congestion** — terminal session listings use reserved control reply capacity, so full PTY output queues cannot silently lose them. Temp uploads use four persistent worker slots and bounded chunk queues; Begin, Cancel and staging cleanup perform disk I/O off the receive loop. A full upload queue fails that upload with a retry message while Ping/Cancel and terminal traffic continue. Queued final chunks remain cancellable until their worker finishes. Stats response tasks are bounded and owned by the connection.
- **Terminal transient stalls and recovery** — Agent PTY workers wait up to 5s for output/confirmation queue capacity without blocking the shared WebSocket loop; detach interrupts that wait. Resume streams a bounded history snapshot on its own worker and holds live output behind it, preserving the replay boundary even with a one-frame queue. Interrupted PTY reads/flushes are retried. The browser shows stalled rendering after 8s and detaches after 30s without parser progress, even when heartbeats continue. Session refresh can be cancelled; End invalidates older refreshes, and leaving the view aborts its pending requests. WebSocket control-send failures now show a recovery notice.
- **Terminal resume query replies** — history replay no longer sends old palette, device, or cursor query replies into the current shell. The Agent reports the replay byte count, Hub forwards it, and the browser enables input only after xterm finishes parsing that history.
- **Terminal login lifetime** — logout immediately detaches that login's terminal connections; expired sessions cannot forward input or output, and idle connections check expiry every 30s. Cookie rotation keeps attachments valid; shells remain available for an authenticated resume.
- **Terminal output overload** — xterm's unparsed output is capped at 1 MiB. Overload or parsing failure displays a recovery notice and detaches while preserving the shell, instead of silently losing output or growing memory without a bound.
- **Terminal large pastes** — UTF-8 input is split into at most 16 KiB frames and paced by Agent acknowledgements after PTY writes. The browser bounds queued input to 2 MiB, shows progress and cancellation, and detaches on a 15s write stall. Cancelled or stalled input can be partially delivered; the notice asks users to resume and check. Update Hub, frontend, and Agent together: new frontend connections require input acknowledgements, resumes also require replay metadata, and older components produce an update notice while leaving the shell running.
- **Agent responsiveness during network stalls** — socket writes run independently of incoming requests, with separate bounded queues for directory metadata and file chunks. Small replies use TCP_NODELAY. Outgoing heartbeats no longer reset the inbound silence deadline, so a half-open connection reconnects instead of remaining stuck.
- **Transfer clipboard uploads** — a pasted image is collected from one clipboard file source, preventing duplicate uploads when the browser exposes separate objects for the same image.
- **Login input borders** — restore the theme border color after focus or validation errors clear.

## v1.9.5 — 2026-09-15

### Added
- **Paste images into Transfer** — use Cmd/Ctrl+V to upload screenshots or copied images into the agent's temp folder. Pasting into editable text fields remains available; invalid or overlong image filenames receive timestamped names.

## v1.9.0 — 2026-09-15

### Changed
- **Identical to v1.8.0.** Withdraws 1.8.5–1.8.9.

### Added
- **Persistent remote terminal with Agent-local 2FA** — local `agent --setup-terminal-2fa` wizard; Hub never enrolls or stores secrets. Every xterm open/resume forwards a fresh code to Agent for verification. Shells survive browser navigation, transport loss, Hub restart and idle time; Sessions provides Resume and explicit End. Agent restart loses sessions. Recent output replay is capped at 256 KiB. Single-use, principal/agent-bound 60s WS tickets replace renewable Hub TOTP tickets.
- **Temp upload folder** — the agent now maintains a dedicated write-scoped scratch folder (`<data_dir>/temp/agent-temp-copied-file` by default; `FILEBOX_AGENT_TEMP_DIR` / `FILEBOX_AGENT_TEMP_UPLOAD_NAME` or agent.toml `temp_dir` / `temp_upload_name` to customize). Drag small files anywhere onto the hub (or use the Transfer view) and the agent writes them ONLY inside that folder — single-component name validation, 0700 staging, atomic no-clobber publish with collision suffixes, canonical-path re-verification, per-file (default 20 MiB) and total-folder (default 1 GiB) quotas, symlink-safe one-click cleanup, Cancel/disconnect abort, and startup reaping. Uploads live in a dedicated sidebar **Transfer** view (gated by `capabilities.temp_upload`); Files stays read-only. Other tabs refresh via SSE `temp_updated`.
- **Login audit** — the hub now records every sign-in (success, failed, and rate-limited) and sign-out with username, client IP, user agent, and timestamp. Records persist in a bounded JSONL sidecar next to the hub config (`audit-log.jsonl`, mode 0600, ~2000 entries, auto-compacted) and survive restarts. A new sidebar **Audit** view (available even without a selected agent) lists the trail newest-first with "Load older" paging, backed by the session-protected `GET /api/audit/logins` endpoint. Write failures never block or reject login — the trail degrades to in-memory-only with a warning.
- **Explorer workspace** — an independent, optional tree-based file view alongside the existing Files/breadcrumb workspace. It reuses previews, collections, and path copying while bounding work with virtual scrolling, two concurrent directory loads, 32 expanded folders, a 64-directory/20,000-item LRU cache, scoped refresh, and cancellation whenever the view is hidden.
- **Office preview** — optional Agent-side LibreOffice conversion: Word/PowerPoint reuse the PDF viewer, while `xls`/`xlsx`/`xlsm`/`ods` export every worksheet as UTF-8 CSV and reuse the existing CSV viewer. Configure `FILEBOX_AGENT_SOFFICE` (rootless tarball install supported); gated by the compatibility capability `capabilities.office_pdf_preview`. Progress + cancel, per-job sandbox/profile, process-group kill on timeout/cancel, bounded on-disk derived-file cache, and browser Settings switch (`filebox.officePdfPreview`, default on).
- **Workspace Search** — sidebar Search view with fd-like Files mode (filename substring) and rg-like Content mode (case-insensitive regex + context). Scoped to one root and optional folder; optional extension filter. In-process on the agent (`ignore` + `regex`); path-safe, no symlink follow, denylist-aware. Progress via SSE, cancelable, one concurrent search per agent, scan/result caps for high-load trees. Gated by `capabilities.workspace_search`.
- **Workspace Search ignore + depth** — UI fields for folder names to skip (`renv`, `venv`, `node_modules`, … by default) and max directory depth. Sent per request; prefs saved per backend in the browser. No agent.toml required.
- **Workspace Search results UX** — virtualized hit list (`react-window`) plus a static “Filter results” box over path/context (client-side only; does not re-query the agent).
- **Monaco code preview** — read-only Monaco Editor replaces Prism / `react-syntax-highlighter` for code files (Find, wrap, syntax highlight). Lazy-loaded; not placed in Vite `manualChunks` so the ~4MB editor is not preloaded on every page.

### Changed
- **Preview loading is cached end-to-end** — file previews no longer re-read
  storage and re-transfer bytes on every open. The agent now whole-reads and
  caches small files (≤64 MiB by default,
  `FILEBOX_AGENT_CONTENT_CACHE_BYTES` total budget 1 GiB /
  `FILEBOX_AGENT_CONTENT_CACHE_MAX_FILE_BYTES` per file, size+mtime
  validated, LRU bounded, cleared on root reconfigure) so repeat reads
  answer from memory;
  the hub skips its redundant upfront stat on plain full GETs (the first
  chunk carries size + mtime) and serves `/api/file/raw` with an ETag +
  `Cache-Control: private, max-age=0, must-revalidate` so browsers revalidate
  with a 304 instead of re-transferring an unchanged file over slow agent
  links. Text/markdown/HTML/CSV loading overlays now show byte progress and
  an 8-second "still loading" notice instead of a silent spinner.
- **Preview reads are progressive under load** — a stalled shared filesystem
  can no longer hold the first byte hostage: on a cache miss the agent
  serves each requested range with a direct small read (the first byte
  never waits for a whole-file read), while a bounded pool of background
  threads (4 max) reads the whole file in 512 KiB segments; later ranges
  are served from the fill buffer as soon as it passes them, and cancelled
  requests still leave the cache warming so retries converge to memory
  speed. Fills are cancelled and blocked by the generation guard on root
  reconfigure.
- **One preview body at a time, pin what you need** — preview tabs are
  metadata: exactly the active tab mounts a viewer, so switching tabs no
  longer keeps up to five hidden preview bodies alive (previously HTML
  documents stayed fully rendered offscreen, which roughly quintupled HTML
  preview load). Tabs you explicitly **pin** (pin button on the tab, or
  the tab context menu) keep their preview mounted in the background
  instead: switching back is instant and viewer state (PDF page/zoom,
  image zoom, Monaco scroll) survives, at the cost of that one document
  staying fully rendered — your choice per tab. Everything else reloads
  fresh on switch-back.
- **Search jumps remember the mode** — opening a search hit's folder keeps Explorer as the active view when it already is: the tree expands to the folder, selects it, scrolls it into view, and shows a "Located the folder." notice once the reveal settles. A vanished folder settles on the nearest existing ancestor with an honest fallback notice instead of a dead end. Files mode keeps the previous behavior (jump to Files).
- **Refresh restores the browse position** — the selected backend, the Files/Explorer mode, and the current folder survive a page refresh (per-backend positions and per-root path memories are persisted in localStorage). A restored folder that no longer exists falls back to the nearest existing ancestor; a removed backend is simply not re-selected.
- **Workspace Search on mobile** — Search now opens as an iOS-style bottom sheet on phones: it slides up from the bottom over the lower half of the screen (rounded top corners, grabber handle, dimmed backdrop), overlaying the current view instead of replacing it. Dismiss by tapping the backdrop, swiping the grabber/header down, the × button, or Esc; Files/Explorer/… stay put underneath and long scans survive closing. Opening a hit closes the sheet to reveal the Files navigation or full-screen preview. A dedicated Search button sits at the right of the mobile top bar (next to the agent status), alongside the sidebar entry.
- **Directory cache re-stat cooldown** — cache hits refresh page metadata so
  in-place file edits surface immediately, but per-entry re-stats are now
  throttled by a default 2s cooldown (`FILEBOX_AGENT_DIR_CACHE_RESTAT_COOLDOWN_MS`):
  rapid scrolling or back-and-forth paging through the same directory pays
  ~1 stat per entry per window instead of per page fetch. Structural changes
  still invalidate instantly; in-place edits surface within one window of the
  last refresh.
- **Explorer sorting** — choose filename or modification date with ascending/descending direction; folders stay ahead of files, missing timestamps stay last, and the browser remembers the preference.
- **Image preview** — flex stage fits tall images; wheel / pinch zoom and pointer pan; dimension downscale caps (max edge 8192, ~16M pixels); `ImagePreview` is now lazy-loaded like other heavy viewers.
- **Preview size confirmation** — images and PDFs (including Office-converted PDFs) require explicit confirmation at 15 MiB or larger; text, Markdown, and HTML require confirmation at 2 MiB or larger. CSV and TSV require confirmation from 2 MiB through 15 MiB and stay download-only above 15 MiB.
- **HTML preview links work** — the preview iframe now loads the HTML file through the tokenized route in document mode: the hub injects a locked absolute `<base>`, CSP and charset meta, and an anchor fixup server-side on navigation requests, so relative links between files and `#fragment` links inside a page navigate correctly (previously they resolved to raw, frame-blocked responses or the 403 directory URL). Subresource/HEAD/XHR requests stay in the locked-down raw mode; `../` remains a hard sandbox boundary; documents over 64 MiB are refused with a clear error instead of being served.
- **HTML preview document cap raised** — document-mode HTML previews (including injected `<base>`/CSP handling) now accept files up to 64 MiB, up from 32 MiB.
- **CSV preview hardening** — the table keeps only the first 100 logical records, correctly handles quoted multiline cells, and avoids expanding the full file into a line array.
- **Login** — removed the misleading `admin` username placeholder; credentials must still be typed explicitly.

### Fixed
- **Floating Search window can no longer be stranded off-screen** — dragging the window up previously stopped only once its *bottom* sliver (body content) was visible, which meant the header — the only drag handle — could fly entirely off the top edge with no way to pull the window back (and the lost position was persisted to localStorage). The vertical clamp now pins the header on screen, and a cancelled pointer gesture (touch / OS grab) finalizes the drag like a pointerup instead of leaving a stuck transform.
- **Explorer interaction recovery** — directory rows can pin/unpin folders without losing expanded state; queued, slow, paginated, cancelled, timed-out, refreshed, and failed loads have visible status with Cancel/Retry controls; Hub/network errors keep actionable messages; shared Files/Explorer clipboard copying times out into a verified fallback instead of hanging; abandoned directory/stat/read requests now cancel Agent work end-to-end; directory scans use an isolated worker pool plus bounded, cancellable caches so pathological trees cannot starve file previews.
- **Linux-first Office conversion** — musl builds no longer depend on a glibc-only `libc` typedef; Office job/cache storage is owner-only, LibreOffice profile paths use byte-safe file-URI encoding, and pipe cleanup is time-bounded so an escaped helper cannot freeze future previews. A path-filtered, auto-cancelling musl check now validates Rust changes before release tags.
- **PowerPoint PDF reliability on Linux** — replace the misleading 2 GiB `RLIMIT_AS` cap with request-scoped resident process-tree accounting, raise the descriptor headroom for complex presentations, validate PDF structure before caching, discard malformed cached artifacts, and let browser decode failures force one clean reconversion instead of looping on the same bad cache.

### Security
- **Dependency CVEs** — bcrypt 0.19.1 → 0.19.2 (RUSTSEC-2026-0199 panic-DoS); crossbeam-epoch 0.9.18 → 0.9.20 (RUSTSEC-2026-0204); npm `dompurify` overridden to 3.4.12 (Monaco transitive XSS advisories).
- **Workspace Search content open** — content mode now uses the same openat + `O_NOFOLLOW` chain as file reads, closing an intermediate-symlink TOCTOU gap.
- **Denylist expanded** — `shadow`/`gshadow`/`sudoers`, `.pgpass`/`.htpasswd`, `credentials.csv`/`credentials.txt`, `secrets.y{a,}ml`/`secrets.toml`, `*.tfstate`, `*.kdbx`, and related cloud credential filenames.
- **Path validators** — pin/collection paths reject `\`; Hub WS debug logs no longer print raw post-auth frames (avoids token leakage).
- **Terminal hardening** — local failure limiter and anti-replay survive reconnects; unconfigured Agents refuse opens. Active Agent config path/inode is denied to browsing/search. Connection-generation ownership, bounded queues, PTY writer threads, open deadlines, late-request cancellation, visible congestion errors and fresh-code reconnects protect the shared transport. Ticket and code stay out of URLs; xterm is shown only after Agent confirmation. Browser heartbeat timeouts release abandoned attachments while preserving shells; queue-full detach waits for capacity and forces only the original Agent transport to reconnect on failure. Connection timers stop on terminal errors/closure so actionable failures remain visible.
- **CSRF synchronizer token** — login issues a per-session CSRF token (JSON + non-HttpOnly `filebox_csrf` / `__Host-filebox_csrf` cookie). Protected API calls must send `X-CSRF-Token` (header only). Blocks same-site sibling pages that can send the session cookie but cannot read the CSRF cookie.
- **GET access tokens** — `POST /api/access-tokens` mints short-lived, purpose-scoped bearers for headerless GETs (`/api/file/raw` downloads / PDF ranges, `/api/events` SSE). The CSRF secret is never placed in URLs, history, or proxy logs. File tokens have a 15m TTL and path scope but no cumulative request quota; request counts are diagnostic only. The PDF viewer remints once on auth failure (403/429). Scope checks parse query strings with the same `form_urlencoded` decoder as axum `Query`.


---

## v1.8.0 — 2026-08-20

### Fixed
- **Image preview / download no longer crawls at ~50 KiB then stalls** — the agent treated a single short `read()` (typical NFS rsize) as a finished WS chunk and re-opened the file for the next 50 KiB, so each round-trip re-paid metadata latency (often ~10s). Reads now loop until a full 512 KiB FileChunk or EOF, sequential chunks of the same file skip canonicalize/open/stat for a short restat window and wait for a full chunk from the in-flight fill instead of competing with it, and `O_NONBLOCK` is cleared once the leaf is a regular file. Image loading overlays now show byte progress like text/markdown.
- **PDF (and Office-to-PDF) preview no longer issues 64 KiB Range GETs** — pdf.js defaulted to `rangeChunkSize = 64 KiB`, so one document became dozens of Hub stat + Agent open round-trips on the same slow WS. The viewer now fetches the file once (session + CSRF, retry, byte progress, cancel) and hands the bytes to pdf.js, which is the same sequential 512 KiB path as images.
- **HTML preview no longer downloads the file twice** — the sandboxed iframe used to wait for a full `/api/file/raw` GET (source/warning) before requesting the same document through the preview session. Preview starts from the session URL; source view fetches on demand.
- **Raw file streams prefetch the next Agent chunk** while the current one is flushed to the browser, so preview/download no longer pauses a full Hub↔Agent round-trip between 512 KiB frames. Preview byte progress is throttled to ~100ms so the overlay stays live without a React update per TCP fragment.


---

## v0.9.18 — 2026-07-22

### Changed
- **Workspace Search UI polish** — denser toolbar aligned with Files/Collections (28px controls, single query row), quiet inline plan line that only surfaces non-default constraints, softer progress/empty chrome, and flatter find-mode hit rows (#33).


---

## v0.9.17 — 2026-07-22

### Fixed
- **Safari HTML preview white screen** — sandboxed preview now uses `srcDoc` / `srcdoc` instead of a `blob:` iframe `src`. WebKit leaves sandboxed blob iframes blank without `allow-same-origin`; Chrome did not. Open-in-new-window uses the same pattern for its nested frame (#31).

---

## v0.9.16 — 2026-07-20

### Changed
- Release cut from current `main` (CollectionPicker stay-open UX from #28; session/auth hardening from v0.9.14).


---

## v0.9.14 — 2026-07-19

### Fixed
- **Forced re-login / half-hour dropouts** — session cookie rotation no longer races with parallel API/SSE traffic; CSRF and GET access-token checks run before any cookie-id mutation; stable `principal_id` for ownership; sliding session TTL; EventSource remints the 30m events access token before expiry.

---

## v0.9.0 — 2026-07-16

### Added
- **Virtual collections** — per-agent named lists of file references that may span multiple roots. Create / delete collections, add or remove items, and browse them in a dedicated Collections workspace. Files can be added from the file browser via the CollectionPicker (including atomic create+add). Collections persist on the agent in `agent_state.json` with an independent `collections_revision`; offline edits coalesce into a pending update and apply on reconnect. Legacy agents without the capability receive `400 unsupported_feature`.
- **Shared file-list workspace** — Files and Collections share `FileEntryList` / `WorkspaceSplit`, with adaptive CSS-grid columns that protect name / date / size widths in narrow split panels.

### Changed
- **Lowercase brand** — UI copy uses "filebox" consistently.

### Fixed
- CollectionPicker floating popup positioning and styling.
- Collections reject / pending state, metadata refresh loop, and narrow-layout crushing of the filename column.
- File-list header/row column alignment, including cross-year and pre-2000 date widths.

---

## v0.8.9 — 2026-07-15

### Added
- **Built-in configuration setup** — `hub --init-config` creates `config/hub.json` with an internally generated agent token and bcrypt hashes; `agent --init-config` creates `agent.toml`. Both support `--output` and `--force`, create private `0600` files, and require no external bcrypt, OpenSSL, Python, or shell helper. The old `scripts/gen_config.sh` path is retired.
- **Home-path roots** — root paths may be `~` or `~/…`; the agent expands them against its own `$HOME` and rejects escapes such as `~/../…`.
- **Modification-date filter** — presets (today, yesterday, 7d / 30d / 90d / 365d) plus custom after/before dates in the file browser.
- **Preview tab polish** — tab-jump dropdown among open tabs; context-menu bulk close (this tab / left / right / all); `PreviewErrorBoundary` isolates viewer crashes; missing files surface as local retryable preview errors.
- **Recently modified highlight** — file rows accent the modified date when mtime is within the last 15 minutes.

### Changed
- **Shorter installation flow** — README and release-package instructions use the downloaded Rust binaries directly for configuration.
- Agent settings UI polish; denser mobile folder tree; sidebar collapse animation without main-column jank.

### Fixed
- Home-path traversal / expansion edge cases, hub–agent apply race, and file-list layout bugs.
- **Preview keyboard navigation** — Left/Right moves through files in the current directory (or collection) and replaces the active preview; it no longer cycles only the open tab strip.

---

## v0.8.0 — 2026-07-11

### Changed
- **Denser desktop sidebar** — reduced the expanded sidebar from 200px to 176px and the collapsed rail from 56px to 48px, with tighter desktop-only spacing for agents, navigation, pinned folders, and footer controls. The mobile drawer keeps its existing 280px touch layout.
- **File-row copy placement** — the per-row copy button now sits at the trailing edge of the filename column while the modified-date and size columns retain protected, non-shrinking widths.

### Fixed
- **Preview tab keyboard navigation** — Left/Right now cycle only through previews that are already open, preventing keyboard navigation from creating or switching to nonexistent tabs.
- **Unavailable-root updates** — a previously configured root that disappears can still be disabled or deleted, but cannot be re-enabled until it resolves to a directory again; newly added invalid roots remain atomically rejected.
- **Mobile process names and states** — the process table now gives PID, user, process name, and state stable mobile widths, with later metrics available by horizontal scrolling instead of collapsing names to a single character.
- **Process table alignment** — headers and virtualized rows share the same box model and account for the platform scrollbar width, keeping every column aligned across desktop, mobile, and user-filtered views.

---

## v0.7.0 — 2026-07-10

### Added
- **Multi-tab preview workspace** — open multiple file previews, switch and close tabs, navigate to the previous or next file with the arrow keys, and close the active preview with Escape. Only the active preview body is mounted, keeping heavy preview resources bounded.
- **Manual in-place updates** — Hub and Agent now support `--update`, downloading the matching Linux release, verifying `SHA256SUMS.txt`, refusing downgrades by default, and accepting HTTPS release mirrors.
- **File-type badges and resizable directory tree** — file rows show category-colored extension badges, and the desktop directory tree can be resized and reset with its width persisted locally.

### Changed
- **HTML preview diagnostics** — detects missing charset declarations and non-standard HTML structure, can inject `<meta charset="utf-8">` automatically, and exposes source/preview controls.
- **File browser polish** — refreshed the shared visual tokens, date formatting, directory navigation controls, and file-list presentation for denser desktop browsing.
- **Root configuration validation** — newly added or changed roots must resolve to directories, while previously configured roots that disappear remain editable so they can be disabled, deleted, or repaired without blocking atomic updates.

### Security
- **Path-resolution hardening** — canonicalizes the root before resolving targets, keeps containment checks explicit, and returns distinct errors for unknown roots, inaccessible roots, missing paths, and path escapes.

### Fixed
- **Preview keyboard navigation** — arrow-key navigation now moves through files in the current directory instead of cycling unrelated open tabs.

---

## v0.5.0 — 2026-07-03

### Added
- **System monitor rework** — rewritten sysinfo collector safe for HPC boxes (10k+ PIDs, terabyte memory). Uses `ProcessRefreshKind::without_tasks()` to skip the O(procs × threads) `/proc` recursion that froze 1 TB machines; sysinfo `multithread` feature for parallel scanning; single-pass aggregation into per-process, per-user, and global totals; O(N) quickselect for top-k instead of full sort; `Users::refresh()` throttled to 5 min. TTL-cached `StatsCache` with fresh/stale/cold states and CAS de-dup so readers never block the producer.
- **Per-user & per-process UI** — three-tab SystemStats (Overview / Users / Processes). Processes tab: `react-window` virtualization, row → detail panel with full command + metric chips, filter by uid, hide-kthreads toggle, display limit 50/100/200/500 persisted to localStorage. Users tab: per-user CPU/memory share bars + sortable table with node-share %.
- **About dialog** — click the version number in the sidebar footer to open an "About filebox" dialog (version, dev/production hint, homepage link).
- **Pinned Folders** — per-root pinned-folders section in the sidebar. Collapsed sidebar shows a single Pinned entry with a count badge (popover). Pin/unpin via single-item atomic PATCH deltas; bounded, abortable, TTL-cached existence probe.
- **License attribution** — NOTICE + NOTICE.csv manifests (282 Rust crates, 138 npm production packages; all permissive). `scripts/gen_notice.sh` reproduces them.

### Changed
- **Process cap raised** to 500 (`TOP_PROCESSES`), backed by real data; payload stays under the 1 MB limit.
- **Users-tab CPU share math fixed** — denominator was `cpu_usage_percent` (node-normalized) but each user's `cpu_usage` is a raw per-core sum that can exceed 100, producing impossible values like "533% of node". Now normalized against the sum of all users so shares stay in [0, 100] and sum to 100%. Bar color decoupled from share (color by absolute load, width by share). Relabeled "CPU·node"/"%node" → "CPU share"/"% of RAM".

### Security
- **Dependency vulnerabilities patched** — anyhow 1.0.102 → 1.0.103 (RUSTSEC-2026-0190, soundness); quinn-proto 0.11.14 → 0.11.15 (RUSTSEC-2026-0185, CVSS 7.5 DoS). Frontend: 0 vulnerabilities across 138 production deps.
- **Resource-update path hardened** — offline pin deltas now chain onto the existing pending update instead of overwriting each other; `patchRoot` rejects on `ok===false`/`state===rejected` so a rejected apply surfaces as an error; capability gate returns `400 unsupported_feature` for pin ops against legacy agents; `pending_update` survives re-register; pending responses cleaned up on send failure.

### Fixed
- **PDF preview flicker/jump loop** — while a visible page's canvas was still loading, `height:auto` collapsed the wrap to the spinner's ~20 px, shifting total document height, toggling the scrollbar, changing `contentRect.width`, and re-rendering every page in a self-sustaining loop. Fixed with `scrollbar-gutter: stable` (stable `contentRect.width`) + `minHeight: placeholderHeight` on page wraps (prevents collapse while loading).
- **github-pages workflow trigger** — `pages.yml` was triggering on `v*` tags, but the `github-pages` environment's deployment-branch rule only permits the `gh-pages` branch, so tag-triggered runs were rejected before any step executed. Reverted to `gh-pages` branch push + `workflow_dispatch`.

---

## v0.4.5 — 2026-06-21

### Added
- **Address bar** with auto-complete, breadcrumb navigation, full-path paste support, and pencil edit button
- **Path memory** — switching between roots or agents now remembers and restores the last visited path for each agent+root combination
- **Filename alignment toggle** — toolbar button to switch between left-align and right-align filenames, making the varying suffix of long AI-generated filenames visible without scrolling
- **Filename font toggle** — toolbar button to switch filenames between sans-serif (default) and a screen-optimized serif (Georgia stack). Serif shapes read more distinctly than sans when fatigued, helping tell similar filenames apart. Affects filenames only; dates/sizes stay sans. Preference persisted in localStorage.
- **Copy-address toolbar button** — copies the full server-side path of the directory currently being viewed (root `path_display` + current path). Disabled until a root is selected.
- **Custom root-selector dropdown** — replaced the native `<select>` root picker with a hand-rolled dropdown whose panel shows each root's server path under its name. Themed inline to match the toolbar, closes on click-outside / Escape, and adapts to mobile (toolbar wraps, trigger spans the row, panel right-pins so it never overflows the viewport).
- **`.Rprofile` / `.Renviron` preview** — these R dotfiles have no real extension; they now preview as R source with syntax highlighting.

### Changed
- **Filename readability** — filenames bumped from 13px Regular to 14px Medium (500). The heavier weight resolves confusable glyph pairs (I/l/1, O/0/o) that made names blur together. Row height unchanged (stays compact).
- **Per-row Copy button copies the full path** — it previously copied only the bare filename; it now copies the full path (directory + filename) and shows a clipboard / checkmark glyph instead of text, matching the toolbar copy button.
- **Refresh button uses an SVG icon** — the ↻ text character is replaced with an SVG glyph so it renders consistently across fonts and platforms, matching the other toolbar icons.

### Fixed
- Dev-mode cookies (`FILEBOX_DEV_MODE=1`) — `Secure` flag no longer breaks HTTP localhost sessions
- Login response no longer wipes the session it just set — `/api/session/exchange` previously appended a second `filebox_session=; Max-Age=0; Secure` Set-Cookie on the login response, which cleared the valid session cookie immediately, leaving every subsequent `/api/*` request unauthenticated (manifested as "No agents connected" right after a successful login). Removed the stray clear; login now emits a single Set-Cookie.
- HSTS only sent over TLS — the hub previously emitted `Strict-Transport-Security` unconditionally, including on plaintext HTTP, which poisoned browsers into force-upgrading `http://` to `https://` against a hub that only listens on plain HTTP. HSTS is now gated on the request actually arriving over TLS (direct `https` or `X-Forwarded-Proto: https`). Production behind nginx is unaffected.
- Race condition on agent switch — stale API responses from the old agent can no longer overwrite correct data from the new agent
- Polling-induced layout jumping — health polling previously created new array references every 5 seconds, triggering spurious directory reloads; now only updates state when data actually changes
- Filename right-align actually keeps the suffix — the toggle previously only set `text-align:right`, which still clipped the suffix; it now uses RTL direction + bidi-isolated text so long filenames show `…suffix` (e.g. `…_REWIND_A_1708.md`). Also: new align-edge icon glyph, Copy/denied controls stay anchored, preference persisted in localStorage
- Settings page overflow at narrow widths and high browser zoom — the agent settings header and root manager rows no longer push past the container; flex children gained `minWidth: 0` and the meta / add-rows wrap.
- Border turns black after focus — the root-selector trigger and the filter input used the `border` shorthand in their base style but a `borderColor` longhand in their override, so React's style-diff cleared `borderColor` on close and fell back to `currentColor` (near-black). Both now use border longhands.

---

## v0.4.0 — 2026-06-19

### Security
- Harden HTML preview resource access — sandboxed preview sessions with TTL, per-session request/byte limits, and directory-scoped bearer tokens
- Harden file access and session security — stricter path canonicalization, symlink escape detection, expanded sensitive-file denylist

### Added
- Agent guidance — contextual hints in the agent settings panel

### Changed
- Collapsible sidebar for more preview space
- TIFF image preview support
- Shared large-file gate across all preview types (consistent slow-detection + loading overlay)
- Custom symlink icon to distinguish links from regular files

---

## v0.3.1 — 2026-06-17

### Changed
- Cache-Control headers for static assets (better reload behavior)
- Version number displayed in the UI
- Mobile settings panel improvements

---

## v0.3.0 — 2026-06-16

### Changed
- **Large-file preview overhaul** — streaming text chunks, cancel button, PDF virtualized pages
- Preview pane no longer force-downloads large files; instead shows a progressive loading experience

---

## v0.2.7 — 2026-06-16

### Fixed
- Mobile column header misaligned with row content

---

## v0.2.6 — 2026-06-16

### Fixed
- PDF preview loading overlay escaping its container bounds

---

## v0.2.5 — 2026-06-16

### Fixed
- Pin `pdfjs-dist` to 5.4.296 to match `react-pdf`'s expected version (fixes PDF rendering on some browsers)

---

## v0.2.4 — 2026-06-16

### Added
- File name tooltip on hover in file list rows

### Changed
- Replace iframe PDF preview with PDF.js for cross-browser support (including mobile browsers without native PDF viewers)
- Split preview components into lazy-loaded chunks; vendor chunks cached independently — initial JS reduced 14x
- Remove legacy install scripts; install flow now points to GitHub Releases

### Fixed
- Mobile file row: modified date was being squeezed out on narrow screens

---

## v0.2.3 — 2026-06-16

### Added
- `gen_config.sh` — prints `hub.json` or `agent.toml` to stdout using `openssl` + `mkpasswd` (no Python dependency)

### Changed
- **Reconnect hardening** — agent now survives 24h+ hub outages with exponential backoff, jitter, and stable-connection threshold reset
- Hub abort-on-reregister: new WS connection for the same agent cleanly replaces the old one
- `same_channel` ownership check prevents stale connections from clobbering fresh ones
- Preserve FileBrowser navigation state across mobile preview toggle

### Fixed
- Reconnect race that broke agent registration after TCP drop
- Several reconnect edge cases found in code review

---

## v0.2.2 — 2026-06-15

### Fixed
- Release CI: static-link check inverted to fail only on explicit dynamic linkage

---

## v0.2.1 — 2026-06-15

### Fixed
- Release CI: use `file(1)` instead of `ldd` for static-link verification (more portable)

---

## v0.2.0 — 2026-06-15

Initial public release.

### Core
- **Hub** (Rust + Axum + Tokio) — serves frontend, manages agents, proxies file operations
- **Agent** (Rust + Tokio) — connects outbound to hub via WebSocket, serves local files + sysinfo
- **Frontend** (React + TypeScript + Vite) — file browser, preview pane, system stats, agent settings

### Preview
- Markdown (rendered + sanitized), Code (syntax-highlighted), PDF (react-pdf), Image (large-file aware), HTML (sandboxed blob URL), CSV (table)

### Security
- bcrypt password hashing, HttpOnly + SameSite=Strict session cookies, per-IP login rate limiting
- Path safety: canonicalization, symlink escape detection, sensitive-file denylist (`.env`, `.ssh`, credentials, private keys)
- Read-only by design — no writes, no shell, no arbitrary proxying

### Infrastructure
- GitHub Actions release pipeline: `v*` tag → musl Linux x86_64 tarballs + SHA256SUMS
- `scripts/release.sh` — version bump + commit + tag + push
- `scripts/gen_config.sh` — config generation
