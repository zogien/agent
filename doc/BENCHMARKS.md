# Benchmarks

## 1. Local performance gates (zero cost, run anytime)

| Gate | Command | What it checks |
|---|---|---|
| Plugin snapshot regression | `zig build plugin:bench` | Zero-provider immutable plugin snapshot benchmark |
| Test-throughput integrity | `python3 scripts/rule_control.py check` | Lean-pinned five-point coverage/failure semantics for the sharded test graph |
| Sealed gateway load | `zig build sealed:bench -Doptimize=ReleaseFast -- --concurrency N --runs R --steps S --latency-ms L` | Steps per second, gateway overhead above the mock model's measured latency (p50/p95/p99), queue wait, admission counters, provider-cache hits; `--direct 1` measures host + mock alone ([SEALED_GATEWAY_SCALE_DESIGN.md](SEALED_GATEWAY_SCALE_DESIGN.md) §10) |

**Sealed gateway, first recorded run** (2026-10-16, Windows 11, 28 logical
CPUs, ReleaseFast, in-process mock model, `METACODES_LOG=error`; commit of
this table's PR). The two defects the benchmark found before these numbers:
a 16 MiB request buffer allocated and zeroed per connection (now 64 KiB,
grown on demand), and the process-wide request-setup gate of 8 that counted
the wait for a model's first byte (now raised to the server's model-slot
cap). Mock latency is nominal; the mock reports its actual sleep.

| Load | Steps/s | Step p50 / p99 (ms) | Overhead above mock p50 / p99 (ms) | Queue wait avg (ms) |
|---|---|---|---|---|
| 8 clients, mock 0 ms | 7 111 | 1 / 3 | 1 / 3 | 0 |
| 64 clients, mock 20 ms (actual 30) | 1 835 | 33 / 39 | 3 / 9 | 0 |
| 256 clients, mock 50 ms (actual 58), 112 workers | 1 676 | 136 / 196 | 76 / 136 | 72 |
| direct to mock, 64 clients, mock 20 ms | 2 048 | 31 / 36 | 2 / 7 | — |

Reading: the gateway's own cost per Step is 1–3 ms; at 64 in-flight Steps
it keeps pace with the host (direct 2 048/s versus 1 835/s through the
gateway); at 256 clients the fixed worker pool (112 threads) becomes the
limit and queue wait appears, which is the trigger §3 names for the evented
backend. Before the two fixes the same 64-client load ran at 249 Steps/s
with a p50 of 141 ms.

### Footprint snapshot

Measured 2026-10-18 on Apple Silicon, macOS, `main` at `7efc170`, built with
`zig build -Doptimize=ReleaseSmall` into a scratch prefix (development layout:
TinyKG not staged, so the run below had memory degraded; `METACODES_JEV_URL=off`).
One machine, one sitting; these are observations, not gates.

| Measurement | Value | How |
|---|---|---|
| Core binary | 5,501,128 bytes (4.9 MB stripped, 2.6 MB gzipped) | `wc -c`, `strip`, `gzip -c \| wc -c` |
| Warm start, `--help` | 5.1–7.2 ms over 6 runs | wall time after one warm-up run |
| Idle process peak RSS, `--help` | 2.7 MB (1.7 MB peak footprint) | `/usr/bin/time -l` |
| Headless run, 20 tool rounds | 23 MB peak RSS (13.9 MB peak footprint), 2.3 s wall | `-p` with `--permission bypassPermissions` against a local Anthropic-SSE mock that answers each turn with one `Glob` call |
| Release archives, 0.5.0 | 16.6 MB Linux x86_64, 20.8 MB macOS arm64, 16.5 MB Windows x86_64 | GitHub release assets; each holds the CLI, TinyKG CLI and daemon, both Lean kernels and ripgrep |

Same machine, the same `--help` peak-RSS probe on two other agent CLIs:
Codex CLI 0.163.0 at 20 MB and Claude Code 2.1.278 at 121 MB. `--help` is only
the process floor, not a session; it is reported because it is reproducible
with one command, not as a like-for-like workload comparison.

The size red line in [PERF_MEMORY_PRINCIPLES.md](PERF_MEMORY_PRINCIPLES.md) §2
was first calibrated on a 1.29 MB build (2026-06-05) at 1.5 MB; on 2026-10-18 it
was recalibrated to 6 MiB from this measurement. Startup and idle RSS stay
inside their original lines, and the 20-round run is inside the 30 MB typical
session line.

Build/test performance experiments follow the recording discipline normatively
listed in [tests/README.md](../tests/README.md) — timings, resource ceilings,
result counts, shard/platform/toolchain, and cache state, with cold and warm
cache as separate experimental conditions.
