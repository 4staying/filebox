# Hub and Agent transport tests

## Workstation checks without network traffic

Run from the repository root with Rust dependencies already cached.

```sh
python3 scripts/session-wan/memory.py
```

The runner uses offline Cargo, one build job and one test thread. Its exact
allowlist excludes tests that bind or connect sockets. Each suite checks its
executed count. The forwarding tests use bounded Tokio memory pipes, WebSocket
framing, mux flow control, mock local services and virtual time. No browser,
Hub server, Agent daemon, proxy or system network changes are needed.

The mixed transfer runs a single ordinary path and a separate redundant pair.
It checks 8 MiB byte for byte and 15 ordered SSE events, including a 47-second
pause. At both 2 s and 10 s base RTT each 1,400-byte segment attempt has a
one-in-three chance of requiring another simulated RTT. Delivery waits for
the slowest segment of a write. Paths have independent delays. The model
does not simulate IP congestion control, shared last-mile capacity, TLS,
kernel buffers or application deadlines. Do not infer throughput from
virtual duration. The virtual-day trial uses small frames and the same
retry model. A repair test also cuts both streams after a POST is received
while its application connection is still open.

The Hub tests cover slot reservation under full ordinary load, late control
replies, data-only liveness, generation changes during admission, cancellation
of the first request during a shared handshake, and selection while both
stream paths are unavailable. A previously available path can disappear
immediately after selection. The replay tests cover that transition separately.

## Separate lab benchmark using real sockets

The remaining commands create real network connections, including loopback
traffic that system filters may inspect. Keep them off workstations reserved
for in-memory testing.

Run from the repository root on a development machine with Rust, Python 3, Node.js 22+, curl, Chrome and the frontend dependencies. This starts real release builds bound to loopback, a private synthetic Agent home, a trusted loopback HTTP service and a userspace TCP bridge. It does not require administrator access or change system networking. The benchmark uses development credentials and plaintext WebSockets only on loopback.

```sh
(cd frontend && npm run build)
cargo build --locked --release --target-dir target/wan-dist --bin hub --bin agent
cargo test --release --locked --target-dir target/wan-lab/target --manifest-path scripts/session-wan/Cargo.toml
cargo build --release --locked --target-dir target/wan-lab/target --manifest-path scripts/session-wan/Cargo.toml
python3 scripts/session-wan/matrix.py target/wan-dist/release target/wan-mixed
```

For before/after comparisons, supply separate directories of Hub and Agent binaries and a new output directory for each run. Use `--modes off` for a baseline that predates the Sessions API. Each JSON file contains one trial and all timing samples. The matrix runner prints a summary, fails on agent registration changes or request errors and refuses to overwrite an output directory. Use `--jobs 1` on busy machines. Chrome logs in before each run. Timed traffic comes from a local HTTP client, so timings exclude browser rendering.

```sh
python3 scripts/session-wan/matrix.py target/wan-dist/release target/wan-files --load file --profiles narrow lossy --modes off heavy --seconds 55
python3 scripts/session-wan/matrix.py target/wan-dist/release target/wan-forward --load forward --profiles narrow lossy --modes off heavy --seeds 301 --seconds 79
python3 scripts/session-wan/matrix.py target/wan-dist/release target/wan-severe --profiles severe --seconds 36
WAN_SESSIONS_FIRST=1 python3 scripts/session-wan/matrix.py target/wan-dist/release target/wan-late-start --profiles narrow lossy --modes off heavy --seeds 301 --seconds 25
```

## Workloads

- Each trial preflights an authenticated 64 KiB file range and a 1 KiB forwarded response. The standard warm-up is 4.5 seconds. With `WAN_SESSIONS_FIRST=1`, only Sessions runs during warm-up after a 3 second cooldown. Foreground requests start at the measurement boundary.
- `mixed` loops over consecutive 64 KiB ranges of an 8 MiB deterministic binary file, runs two concurrent 8 MiB downloads through one trusted forwarded port and requests a 1 KiB response on that port 150 ms after each previous probe completes. `preview` runs only ranges, `file` requests the whole 8 MiB as one range, and `forward` runs downloads and probes. `sessions` runs only the selected readers.
- `off` never opens Sessions. `idle` loads a page first and checks index status every 5 seconds. `read` continuously pages through 640 synthetic messages. `heavy` uses two simultaneous readers, each requesting up to 1 MiB per page. The server may return smaller pages. All modes use the same binary with Sessions capability enabled.
- Every file and forwarded chunk is byte-checked. Completed transcript responses must advance the cursor and match the message count. The runner samples the Agent registration every second. A 45 second no-progress timeout applies to transfers. End-of-trial cancellations are excluded.
- Latencies in milliseconds measure the first nonempty body chunk for requests started and observed in the measurement window. P50 and P95 use nearest rank across pooled samples. Forward latency uses the 1 KiB probe. Goodput is the average of each run's delivered payload bits per second in decimal Mbps. The two forwarded downloads are combined, excluding probes. Counts include bytes received inside the window from partially completed transfers. Large ranges have few latency samples. Check raw counts, errors, completions and spread before interpreting them.

## Network model

| Profile | Mbps each way | Base RTT (ms) | One-way jitter (ms) | Random IP loss each way |
| --- | ---: | ---: | ---: | ---: |
| jitter | 20 | 50 | ±10 | 0 |
| lossy | 12 | 80 | ±15 | 0.5% |
| narrow | 4 | 100 | ±20 | 0 |
| severe | 8 | 150 | ±35 | 1.5% |

All Agent connections traverse the same two directional FIFO queues between smoltcp TCP stacks with CUBIC, 1500 byte MTU and per-flow windows of one base bandwidth-delay product clamped to 16–512 KiB. Jitter changes every 50 ms without reordering. Queues drop arrivals past the greater of 150 ms or six base RTTs. Random IP drops consume link time, including ACKs. TCP handles retransmission. The wire counter includes IP overhead and retries. The browser-to-Hub leg remains local.

Seeds 301, 497 and 823 control the link impairment sequence. Thread scheduling and TCP timing still vary. The virtual TCP stacks and local socket buffers cannot reproduce every operating system, TLS, proxy, asymmetric last-mile path, packet-loss burst or traffic pattern.

## Long-lived forward regressions

Use the build steps above. The following commands run an isolated Agent and Hub,
a trusted local app and the same userspace TCP simulator. The tests use mode
`off` and have their own deadlines. Only the wall-clock soak uses the positional seconds argument.

```sh
cargo build --locked --bin hub --bin agent
node scripts/session-wan/bench.mjs target/debug observed off 301 30 stream-alone
node scripts/session-wan/bench.mjs target/debug observed off 301 30 stream
node scripts/session-wan/bench.mjs target/debug third off 497 30 stream
node scripts/session-wan/bench.mjs target/debug extreme33 off 823 30 stream-alone
node scripts/session-wan/bench.mjs target/debug observed off 301 30 failover
```

| Profile | Base RTT | One-way jitter | Independent loss each way |
| --- | ---: | ---: | ---: |
| observed | 2036 ms | ±397 ms | 19.82% |
| third | 2000 ms | ±240 ms | 33% |
| extreme | 10000 ms | ±300 ms | 18.35% |
| extreme33 | 10000 ms | ±300 ms | 33% |

All four use 8 Mbps per direction. In a symmetric independent model a missing
ping fraction of 10/28 corresponds to directional loss of
`1 - sqrt(18/28)`. A short ICMP trace cannot establish TCP loss or symmetry.

- `stream-alone` checks 15 numbered SSE messages including a 47-second pause
  between events 6 and 7. Compare gaps in milliseconds within each active
  burst. `stream` adds a 512 KiB download after the first event and waits for
  every byte to be verified, even if the events have already finished.
- `failover` uses the frontend test dependencies including `ws`. A local relay
  cuts one of two sockets actively carrying the same binary echo. After a
  second echo it pauses all remaining connections in both directions for
  55 seconds. The same WebSocket must echo all four distinct payloads, with
  exactly one connection to the app. The pause preserves TCP state.
- Each of the runs above checks the original registration ID at the end. Enable
  `WAN_TRACE=1` to inspect connection timing. Keep other loopback load low
  and run seeds sequentially to avoid local connection delays.

### Resumable forwarding regressions

Run these individually with both new binaries. The relay acts only on its own
loopback connections. Run timing-sensitive Rust loopback tests separately.

```sh
cargo test --locked -p filebox-agent -- tunnel_mux::resume_tests --nocapture
node scripts/session-wan/bench.mjs target/debug slow off 301 30 implicit
node scripts/session-wan/bench.mjs target/debug jitter off 301 30 control-stall
WAN_CUTS=100 node scripts/session-wan/bench.mjs target/debug jitter off 301 30 recovery
node scripts/session-wan/bench.mjs target/debug slow off 301 30 stream-mixed
node scripts/session-wan/bench.mjs target/debug third off 497 86400 soak
```

- The Rust tests use real WebSocket framing over memory pipes with Tokio virtual
  time. They cover 80 ms crossed stalls, 100 alternating socket losses followed
  by a simultaneous cut, replay before ACK and a virtual 24 hours at 2 s RTT.
  The virtual day models independent failed **writes** with retry delay. The
  Node trials use smoltcp and drop actual simulated IP packets.
- `implicit` verifies a POST with wildcard Accept and a concurrent verified
  download. Repeating the same route with a different query must use the pair.
  It cuts both sockets during the response and checks exact bytes and POST count.
- `control-stall` freezes only the original control connection, retaining
  bidirectional echo through a new authenticated registration.
- `recovery` cuts a verified copy, checks new data on both paths before the
  next cut, then breaks both and finally disconnects the control socket.
  The browser and local application each keep a single WebSocket. The default
  is two single cuts. WAN_CUTS supports 1–200.
- `stream-mixed` adds a native 8 MiB file, a Sessions transcript page and a
  512 KiB forwarded download to the SSE trial. `slow` uses 1400 ms RTT without
  loss at 10 Mbps.
- `soak` uses the requested duration in **wall-clock seconds**, checks every
  echo, and reports progress once per minute when receiving replies. Its
  temporary test login uses the 30-day cookie so normal one-day expiry cannot
  end a 24-hour trial. The first echo establishes readiness before timing.
