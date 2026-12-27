---
layout: home
title: filebox Docs
hero:
  name: filebox
  text: See server results from any browser
  tagline: Read-only remote file browser · Hub + Agent · No public IP or inbound ports
  image:
    src: /filebox-whale-girl.png
    alt: filebox whale mascot holding a folder box
  actions:
    - theme: brand
      text: Quick start
      link: /guide/quick-start
    - theme: alt
      text: Feature tour
      link: /features/browse
    - theme: alt
      text: GitHub
      link: https://github.com/4staying/filebox
heroShot:
  alt: Real filebox UI with six preview tabs open; the active tab is a multi-page PDF lab report with a correlation heatmap and QC table
  caption: Real Hub + Agent UI · PDF, figure, code, CSV, Markdown and PPT open side by side in tabs
  link: /features/tabs
  linkText: See multi-tab preview
features:
  - title: Browse & preview
    details: Browse large directories with breadcrumbs and pins. Preview images, documents, code, notebooks and tables in place.
    link: /features/preview
    linkText: Preview types
  - title: Multi-tab workspace
    details: Keep reports, figures, code and tables open together. Drag tabs to reorder them or compare two files side by side.
    link: /features/tabs
    linkText: Using tabs
  - title: Search & collections
    details: Search by filename, folder, or content regex. Group files across paths into collections without copying or moving them.
    link: /features/search
    linkText: Search & collections
  - title: Web port forwarding
    details: Open Agent-local web apps (Jupyter, TensorBoard, dashboards) at /_fwd/<agent>/<port>/ over multiplexed tunnels, gated by Agent-local trusted ports.
    link: /features/ports
    linkText: Ports
  - title: Secure by default
    details: Browse read-only with sensitive paths denied by default. Transfer uses a dedicated scratch folder; Ports forwards only Agent-trusted loopback services.
    link: /features/security
    linkText: Security model
---

## Architecture at a glance

```text
Browser ──HTTPS──▶ Hub ◀──WSS (outbound)── Agent ──▶ local files
```

| Component | Role |
|-----------|------|
| **Browser** | Talks only to the Hub, never directly to Agents. Desktop / phone / tablet all work. |
| **Hub** | Authenticates users, serves the frontend, routes requests to the right machine. |
| **Agent** | Runs on each target host and **dials out** to the Hub. Targets need no public IP or inbound ports. |

## How to read these docs

1. [What is filebox](/guide/introduction) — positioning and security boundaries  
2. [Quick start](/guide/quick-start) — four steps to a working setup  
3. [First login](/guide/first-login) — PoW login, pick an Agent, Add Root  
4. [How to use](/features/browse) — feature guides with real UI screenshots  
5. [Ops](/ops/hub) — HTTPS, updates, Office, FAQ  

Docs align with **v3.9.0** (Hub + Agent). Screenshots on this site were captured from a live Hub + Agent session — the same product you get after deploying.
