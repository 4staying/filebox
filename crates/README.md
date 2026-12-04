# crates/ — Rust Workspace

filebox's backend is a Cargo workspace of five crates. Agents dial out to the Hub over WSS; browsers talk only to the Hub over HTTPS.

```text
Browser ──HTTPS──▶ Hub (ServeDir + HTTP/SSE + WS) ◀──WSS (outbound)── Agent ──▶ local FS + sysinfo
```

For top-level product focus, hard rules, and invariants, see root [`CLAUDE.md`](../CLAUDE.md). For local bring-up and `curl` probes, see [`docs/local-debugging.md`](../docs/local-debugging.md).

## Workspace Members

| Crate | Package | Kind | Role |
|---|---|---|---|
| [`protocol/`](protocol/) | `filebox-protocol` | library | Shared WS/JSON/binary frames, capabilities, denylist, tunnel mux framing |
| [`hub/`](hub/) | `filebox-hub` | binary `hub` | Auth, agent registry, HTTP/SSE API, file/search/office/temp/fwd proxies, static UI |
| [`agent/`](agent/) | `filebox-agent` | binary `agent` | Outbound WSS client; read-only FS, caches, search, sysinfo, Office convert, temp upload, loopback fwd |
| [`updater/`](updater/) | `filebox-updater` | library | Shared `--init-config` / `--update` CLI helpers |
| [`llm/`](llm/) | `filebox-llm` | library | Dormant (retained for disabled AI Agents subsystem; see [`CLAUDE.md`](../CLAUDE.md)) |

## `protocol` — Shared Wire Contract

I/O-free shared types: `message.rs` (tagged `HubMessage` / `AgentMessage` enums), `binary_chunk.rs` (compact binary `FileChunk` frames + zstd), `resources.rs` (roots, pins, collections, revisions, `Capabilities`, `TempRootInfo`), `search.rs`, `denylist.rs`, `temp.rs`, `forwards.rs`, `tunnel.rs`, `tunnel_mux.rs`, and `ai_agents.rs` (dormant).

Active capability flags: `pinned_folders`, `collections`, `workspace_search`, `office_pdf_preview`, `temp_upload`, `port_forward`, `tunnel_mux`, `binary_file_chunks`. Vestigial flags (`image_preview`, `pdf_preview`, `serve_dir`) default `false` and are not gated on.

## `hub` — Control Plane & API

Axum server serving `frontend/dist` from disk (`ServeDir`), handling auth/sessions/SSE, and relaying requests over Agent WebSockets.

| Module | Responsibility |
|---|---|
| `routes.rs` / `routes/` | HTTP route table, session/CSRF middleware, access tokens, preview sessions, cancel, roots, collections, forwards |
| `auth.rs` / `pow.rs` / `net.rs` / `audit.rs` | bcrypt auth, scoped cookies, self-hosted SHA-256 PoW, `FILEBOX_TRUST_XFF`, bounded JSONL login audit |
| `ws.rs` / `ws/` | Agent WSS upgrade, bounded auth, generation-owned sessions, binary `FileChunk` fast path, state acknowledgements |
| `agent_registry.rs` / `agent_requests.rs` | Lifecycle, coalesced offline updates, `config_error`, generation-bound response/cancel cleanup |
| `fs_proxy.rs` / `search_proxy.rs` / `office_proxy.rs` / `temp_proxy.rs` | Streaming file reads, Workspace Search, LibreOffice PDF/CSV preview, Temp Upload relay |
| `preview_doc.rs` / `ipynb_preview.rs` | Sandboxed HTML/notebook navigation, `<base>`/CSP injection, 64 MiB cap, read-only nbformat renderer |
| `fwd/` | Loopback Web Port Forwarding (`/_fwd/<agent>/<port>/`), multi-lane muxed data tunnels, streaming compression |
| `events.rs` / `health.rs` / `config.rs` / `state.rs` | SSE fanout, liveness/version, config load, `AppState` |

Key invariants:
- Re-registration aborts the superseded socket; `unregister` verifies `same_channel()` so stale connections never clobber a live agent.
- Replacement registration transfers in-flight desired updates before announcing the new generation; offline edits coalesce (last write wins); rejection never destroys last known-good state.
- Binary `FileChunk` frames bypass JSON deserialization and route directly to the waiting HTTP stream.
- Global request body limit is 1 MiB (Temp Upload overrides per-route to 64 MiB).
- Session/CSRF cookies carry an 8-hex suffix derived from the agent-token hash and listen port (`__Host-` in production).

## `agent` — Data Plane

Outbound-only Tokio process (2 async workers + dedicated blocking I/O pools) that reconnects forever and persists state in `<data_dir>/agent_state.json`.

| Module | Responsibility |
|---|---|
| `connection/` | Reconnect/backoff (`connection.rs`), persistent `AgentRuntime` (`runtime.rs`), handshake (`handshake.rs`), fair bounded writer & session dispatch (`session.rs`), per-feature handlers |
| `fs.rs` / `dir_cache.rs` / `content_cache.rs` | Read-only list/stat/streamed reads (binary zstd chunks), root containment + symlink-escape checks + denylist, mtime-keyed `DirCache`, whole-file `ContentCache` |
| `resources.rs` / `config_store.rs` | Atomic, non-destructive roots/pins/collections/forwards apply and persistence |
| `search.rs` | In-process Workspace Search (`ignore` + `regex`, 1 concurrent scan, cooperative cancel) |
| `sysinfo.rs` | TTL-cached `StatsCache` with single-flight `spawn_blocking` refresh (HPC-safe) |
| `office_convert.rs` | Optional LibreOffice conversion (`FILEBOX_AGENT_SOFFICE`) |
| `temp_store.rs` | Dedicated Temp Upload scratch folder — the Agent's **only** file-write path (0700/0600, `O_NOFOLLOW`, atomic `hard_link`, quotas) |
| `tunnel.rs` / `tunnel_mux.rs` / `trusted_ports.rs` | Loopback-only (`127.0.0.1` / `::1`) port forwarding governed by Agent-local `trusted_ports` (deny-all when empty) |
| `config.rs` | TOML / env bootstrap |

Key invariants:
- Receive loop reserves two control reply slots before accepting requests so `Updated` always precedes `Applied`. Business handlers never block the WS read/write loops.
- Every FS/search request enforces: resolve root → normalize/canonicalize → verify inside root → reject symlink escape → denylist → open read-only.
- Dormant AI Agents modules (`hub/src/{ai_agents_proxy,prompt_review,llm_wizard}.rs`, `agent/src/ai_agents/`, `agent/src/connection/ai_agents.rs`) are retained in-tree but disabled by compile-time flags (`false`); see [`CLAUDE.md`](../CLAUDE.md).

## `updater` — CLI Helpers

Shared `--init-config` (interactive bcrypt hashing, `0600` files) and `--update` (musl tarball download + `SHA256SUMS.txt` verification + downgrade guard) used by both `hub` and `agent`.

## Build

```bash
cargo build --release -p filebox-hub -p filebox-agent
# binaries: target/release/hub  target/release/agent
```
