# Ports

**Web forwarding** opens an Agent's web apps through the Hub. **[Switchboard](#switchboard)** keeps fixed addresses for clients running on the Agent itself.

Use **Ports** on a selected Agent to open Agent-local, loopback-only web services (such as Jupyter, TensorBoard, Marimo, or internal dashboards) through the Hub at `/_fwd/<agent>/<port>/` — without SSH tunnels, VPNs, or inbound firewall ports.

Traffic rides multi-lane multiplexed WebSocket data tunnels between the Agent and Hub, supporting HTTP, streaming responses (SSE), WebSockets, streaming browser compression, and automatic URL / cookie rewriting.

Web forwarding uses WSS only by default. To opt in to native QUIC alongside WSS on the Hub in production, set `FILEBOX_QUIC_LISTEN_ADDR` to `on` / `true` / `1` (binds UDP 443 on the HTTP listener IP) or an explicit socket address (for example `127.0.0.1:8443`). Empty, unset, `off`, `false`, or `0` keep QUIC disabled.

![Ports view with trusted local forwards](/screenshots/05-ports.png)

## 1. Allowlist trusted ports on the Agent

Web port forwarding **denies all ports by default**. Before you can add or open a port in the UI, allowlist the ports you trust on the Agent machine:

- In `agent.toml`:
  ```toml
  trusted_ports = "3080,8888,9000-9010"
  ```
- Or via environment variable (overrides `agent.toml`, including an empty value):
  ```bash
  export FILEBOX_AGENT_TRUSTED_PORTS="3080,8888,9000-9010"
  ```

Restart the Agent after changing this setting. Use comma-separated decimal ports (`1`–`65535`) and inclusive ascending ranges. The Agent rejects `all` and any combination that covers all ports at startup.

- The policy stays **Agent-local** and is never sent to the Hub.
- Existing forwards that are no longer in `trusted_ports` remain saved in `agent_state.json`, show **Not trusted by agent**, cannot be opened, and return `403`.
- To disable web port forwarding completely on an Agent, set `FILEBOX_AGENT_PORT_FORWARD=off` (or `port_forward = false` in `agent.toml`) and restart.

See [Agent config · Trusted Web ports](/ops/agent#trusted-web-ports) for full details.

## 2. Add and open a forwarded app

1. Select an Agent in the sidebar and open **Ports**.
2. Enter the local **Port** and an optional **Name**. Under **Web mode**, choose **Standard** (default) or **Compatibility (SPA)**, then click **Add port**.
3. For existing ports, use the selector beside **Open**. Both **Open** and **Copy link** use the selected mode.
4. Changes made while an Agent is offline coalesce and sync automatically once it reconnects.

### Apps that use a fixed base path (`keep_prefix`)

Most apps work out of the box with no base-path configuration because the Hub strips `/_fwd/<agent>/<port>/` before forwarding upstream and rewrites response URLs/cookies.

If an app is already configured to serve under a specific base path:

1. Expand **Advanced** when adding a port (or toggle an existing row) and enable **App uses this base path**.
2. Copy the shown `/_fwd/<agent>/<port>/` prefix into the app's own base-path configuration.
3. With `keep_prefix` enabled, the Hub preserves `/_fwd/<agent>/<port>/` in upstream HTTP and WebSocket paths.

### Single-page apps (SPA mode)

If the page loads but shows `Not Found`, the client router may be treating the forwarding prefix as part of the app's route. For an app served at `/`, such as a default HAPI installation, select **Compatibility (SPA)** and click **Open** again. Your browser saves the selection per Agent and port. If the selector shows **App base path**, turn off **App uses this base path** to switch modes. That base path setting affects everyone using the port.

SPA mode loads the app's home page in a same-origin iframe. The app sees its own path while the address bar keeps the `/_fwd/<agent>/<port>/__filebox_spa/` prefix. **Copy link** includes this prefix, so update any existing bookmarks. Refreshing a deep link loads the home page and restores the client route. **Copy base path** still copies the original forwarding prefix.

Minimal examples in Chrome passed link clicks, back and forward navigation, and deep-link refreshes with the following routers.

| Routing style | Tested libraries |
| --- | --- |
| Path (`/items/42?tab=a`) | Angular Router, React Router, Vue Router, TanStack Router, Solid Router, Preact Router, Wouter, Navigo, page.js |
| Hash (`/#/items/42?tab=a`) | Angular Router, React Router, Vue Router, svelte-spa-router |

Use standard mode for apps that render different pages on the server, require a top-level window, or block embedding. Filebox preserves the app's framing restrictions. Both modes block service worker registration. Use the app's own origin for offline access or background push notifications.

### Messages appear only after a refresh

If ordinary requests succeed but the browser's Network panel shows repeated zero-byte `EventSource` requests, check response buffering at the reverse proxy. A healthy SSE connection stays open and delivers events in the **EventStream** tab. Hide query tokens before sharing screenshots.

In the existing Nginx or OpenResty `location` that handles `/_fwd/`, set `proxy_http_version 1.1;`, `proxy_buffering off;` and `proxy_cache off;`. Keep the existing Host and WebSocket settings. Check each proxy in the chain. See the [Hub installation guide](/guide/install-hub).

### Loopback Host checks

The Hub presents loopback `Host` / `Origin` / `Referer` headers to the local service so apps with strict localhost checks (such as Jupyter or local API servers) work reliably. When deployed behind a reverse proxy on a non-443 HTTPS port, preserve `Host $http_host` (see [Hub config & HTTPS](/ops/hub)).

## Web forwarding security boundaries

- **Loopback only**: the Agent dials only `127.0.0.1` (falling back to `::1`) on configured, trusted ports — never arbitrary LAN hosts or arbitrary TCP protocols.
- **Not read-only**: a forwarded web app retains whatever local capabilities it has on the Agent host (e.g., Jupyter can write files and run code). Forwarding is **not** a Filebox file-write API.
- **Shared Hub origin**: forwarded pages run under the Hub's origin, so their JavaScript can call Filebox APIs as the signed-in user. **Only forward applications you trust.**
- Active forwarded connections and WebSockets close automatically on logout, session expiry, or Agent disconnect.

## Switchboard

Select an online Agent and open **Ports → Switchboard**. With `port_forward = false`, **Ports** opens Switchboard directly. Update the Agent for local enforcement and reload the updated Hub UI.

1. Enter a **Fixed port** or leave it blank for automatic selection. Optionally enter a **Target port** and click **Reserve outlet**. Use **Add outlet** to create more addresses.
2. Use the copied address, for example `127.0.0.1:12480`, in a client on that Agent. Enter a new target port or pick a shortcut to switch services. Multiple outlets can use the same service.
3. **Check target** attempts a local TCP connection. The panel shows the last connection result and per-outlet session and traffic counters. Counters reset on restart.
4. **Disconnect** leaves the outlet bound. Switching or disconnecting affects new connections only. **Release** closes the outlet and all its sessions.

To change an existing address, click **Edit port** next to **Fixed outlet**, enter the new port and click **Save**. Existing sessions keep running. New clients should use the new address. If the new port is unavailable or the change cannot be saved, the original address keeps working.

Both the fixed port and the target must be outside `trusted_ports`, even when Web forwarding is off. With `trusted_ports = "8888,9000-9010"`, port `9005` is excluded at both ends. An empty list leaves Switchboard available. The Agent keeps the allowlist local. Saved Web entries neither supply shortcuts nor reserve ports after authorization is withdrawn. Outlets cannot target themselves or each other.

The Agent listens on `127.0.0.1` and connects to `127.0.0.1` with fallback to `::1`. Local clients on the same machine can use these addresses. The Hub carries settings and status only. Routing continues through logout and Hub outages.

The Agent saves wiring in `<data_dir>/agent_state.json`. If the section is absent, Switchboard starts empty. Restarting rechecks both ends before listening and retries busy ports at their original addresses. A conflict leaves that route inactive. Edit the fixed port if only that port conflicts. If the target conflicts, release the outlet and recreate it with an eligible target. Other valid routes keep working.
