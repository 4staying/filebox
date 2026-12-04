# Security & sensitive files

filebox’s default posture: **read-only browse, path jail, sensitive files denied**. Transfer writes only to a dedicated scratch folder; Ports forwards only Agent-local loopback services explicitly allowlisted on the Agent.

![Sidebar capability entries](/screenshots/00-sidebar-overview.png)

## Read-only protocol

Browse paths have no write / delete / rename / arbitrary exec messages.

| Exception | Scope | Protections |
|-----------|-------|-------------|
| **Transfer** | Agent scratch directory only | Quotas, no overwrite, not a normal root |
| **Ports** | Agent-local loopback (`127.0.0.1` / `::1`) web apps | Agent-local `trusted_ports` allowlist (deny-all by default); kill switch `FILEBOX_AGENT_PORT_FORWARD=off` |

## Sensitive files denied by default (excerpt)

Even inside authorized roots, matching paths are unreadable:

```text
.git/  .ssh/  .gnupg/  .aws/  .kube/
.env*  *.pem  *.key  id_*  credentials*.json  *.sqlite*
```

plus common credential locations such as shell history. Exact rules follow the current release implementation.

## Path jail

Browse is strictly limited to added roots; `..` and symlink escapes are blocked.

## Auth and trust

- User login happens on the Hub (PoW + session cookie + CSRF).
- Each machine uses its own Agent token (Hub stores only a hash).
- Agents dial out to the Hub; targets need no inbound exposure.
- Production must use HTTPS to protect tokens and sessions.
- Login events appear under sidebar **Audit**.

![Login audit](/screenshots/12-audit.png)

## Architecture notes

Deeper Hub↔Agent trust boundaries, tokens, and rate limits live in the repo developer doc
[`docs/hub-agent-security-model.md`](https://github.com/4staying/filebox/blob/main/docs/hub-agent-security-model.md) (Chinese).

## Web port forwarding (`Ports`)

Web port forwarding lets signed-in users open local web services running on the Agent machine at `/_fwd/<agent>/<port>/`:

- **Deny-all by default**: ports must be explicitly allowlisted on the Agent via `trusted_ports` / `FILEBOX_AGENT_TRUSTED_PORTS` (never advertised to the Hub).
- **Loopback only**: the Agent dials only `127.0.0.1` / `::1`, never LAN hosts or arbitrary TCP targets.
- **Trusted apps only**: forwarded services retain their local capabilities (such as writing files or executing code in Jupyter) and share the Hub origin (so their scripts can call Filebox APIs as the signed-in user). See [Ports](/features/ports) and [Trusted Web ports](/ops/agent#trusted-web-ports).
