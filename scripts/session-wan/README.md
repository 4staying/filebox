# Hub and Agent shared-link benchmark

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
