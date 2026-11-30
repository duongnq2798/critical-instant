# Critical Instant

**Which thread broke your deadline?**

Critical Instant turns QNX 8.0 kernel traces into answers. Wrap a deadline-bound code path in two probe macros, capture with the stock `tracelogger`, and Critical Instant tells you every time the budget was missed, the exact window it happened in, and which threads held the CPUs instead — with evidence you can click through, not a guess.

```
$ instant analyze regression.txt
■ CRITICAL "control_cycle" exceeded its 400.0 µs budget 19× (4.8%)
  Worst instance took 1.26 ms (3.14× budget) on motor_ctrl [4101:1]. The thread was READY
  (runnable but not on a CPU) for 908.0 µs of that instance — CPU contention, not slow code.
  Largest co-runner: camera_pipeline [4106:1].
  ↳ ran during window: camera_pipeline [4106:2] prio 55 = 937.0 µs on CPU 0
  ↳ ran during window: camera_pipeline [4106:1] prio 55 = 936.0 µs on CPU 1
  → Check priorities: is anything at or above prio 50 sharing these CPUs?

$ instant compare baseline.txt regression.txt ; echo $?
Critical Instant regression check FAIL
  ▲ span control_cycle p99: 294.0 µs → 1.12 ms (3.82×)
  ▲ motor_ctrl #1 ready latency max: 3.0 µs → 937.0 µs
1
```

> The output above comes from the bundled **synthetic** demo traces. They are produced by Critical Instant's scheduler simulator, not captured on a QNX target, and every screen and report labels them that way. See [Capturing a real trace](#capture-a-real-trace-on-qnx-80).

## Why the name

In real-time scheduling theory, the **critical instant** (Liu & Layland, 1973) is the moment a task is released at the same time as every higher-priority task. That is when its response time is at its worst. If a task meets its deadline at its critical instant, it meets it always.

That is the moment this tool looks for. In the demo regression, two priority-55 camera workers wake in phase with the priority-50 control loop. Each deadline miss happens at one of those instants, and Critical Instant shows you which one.

## Why this matters

Real-time systems on QNX — motor control, ADAS, robotics, medical devices — fail in time, not in logic. When a 1 kHz loop misses its deadline, the cause is almost never in the loop: a higher-priority thread, an interrupt burst, a slow message-passing server. QNX already records all of this in its kernel trace (THREAD state changes, IPC, interrupts, kernel calls). The hard part is reading tens of thousands of events to connect a symptom to its cause, and noticing when a commit made timing worse.

Critical Instant does that reading deterministically:

| Question | How Critical Instant answers it |
|---|---|
| Did my code meet its budget? | `INSTANT_BEGIN/END` probes emit user events through `TraceEvent()`; every instance is measured against its declared budget. |
| Why did this run miss? | For the worst instance it measures how long the thread was READY vs SEND/REPLY-blocked vs RUNNING, then lists who ran on which CPU during that window. |
| Is anything waiting too long for a CPU? | READY→RUNNING scheduling latency per thread (p50/p99/max), severity scaled by priority rank. |
| Where does message passing hurt? | SEND/REPLY-blocked time per client, with the likely server. |
| Did this change make timing worse? | `instant compare` matches threads across boots and fails CI on regressions. |

## What's in the box

| Piece | Path | Status |
|---|---|---|
| Trace engine — traceprinter parser, thread-state model, 9 analysis rules, regression diff, reports | [`packages/trace-engine`](packages/trace-engine) | ✅ tested |
| CLI — `analyze`, `report`, `compare` (CI gate), `sample`, `doctor`, `serve` | [`packages/cli`](packages/cli) | ✅ |
| Web workspace — diagnostics, budget line, timeline explorer, threads, regression gate, library | [`apps/web`](apps/web) | ✅ |
| HTTP API (local, optional bearer token) | [`apps/api`](apps/api) | ✅ tested |
| MCP server — read-only tools for AI assistants | [`packages/mcp`](packages/mcp) | ✅ tested |
| Claude Code skill | [`skills/critical-instant`](skills/critical-instant/SKILL.md) | ✅ |
| On-target probe header + demo workload (C, QNX 8.0) | [`runtime/qnx-agent`](runtime/qnx-agent) | ✅ builds with `qcc` from SDP 8.0 for x86_64 and aarch64le, 0 warnings ([evidence](docs/evidence/QNX_BUILD.md)); ✅ ran on QNX 8.0 (VirtualBox) and captured real traces ([evidence](docs/evidence/QNX_CAPTURE.md)) |

## Quick start (host: Windows, macOS or Linux)

Requires Node.js ≥ 22.18 (runs TypeScript directly, no build step) and pnpm.

```sh
pnpm install
pnpm test                         # 15 tests: parser (incl. a real QNX 8.0 trace), engine, API, MCP
node packages/cli/src/main.ts sample            # writes examples/traces/synthetic-*.txt
node packages/cli/src/main.ts analyze examples/traces/synthetic-regression.txt
pnpm build:web && pnpm api        # open http://127.0.0.1:8787
```

## Capture a real trace on QNX 8.0

```c
#include "instant_probe.h"            // TraceEvent(_NTO_TRACE_INSERTUSRSTREVENT, ...)
INSTANT_BUDGET("control_cycle", 400);      // µs
INSTANT_BEGIN("control_cycle"); do_control(); INSTANT_END("control_cycle");
```

```sh
# on the target (root)
tracelogger -s 4 -w -f /tmp/run.kev
traceprinter -f /tmp/run.kev -o /tmp/run.txt
# on the host
instant analyze run.txt
```

Full walkthrough including the demo workload (`ChannelCreate`/`MsgSend`/`MsgReceive`/`MsgReply`, prio-55 load injection): [docs/guides/CAPTURE.md](docs/guides/CAPTURE.md).

## How QNX is used

- **Kernel trace (System Analysis Toolkit):** input is `traceprinter` output of `tracelogger` captures. The parser handles its default format (`t:0x… CPU:nn CLASS :EVENT key:value`), multi-line parameters, header keys (`TRACE_CYCLES_PER_SEC`, `TRACE_CPU_NUM`) and 32-bit cycle wrap. Tested against the example in the QNX 8.0 docs.
- **Thread states:** THREAD class events (`THRUNNING`, `THREADY`, `THSEND`, `THREPLY`, `THRECEIVE`, `THMUTEX`, …) are reconstructed into per-thread intervals.
- **Message passing:** SEND/REPLY/RECEIVE-blocked states model QNX synchronous IPC; the demo workload uses `MsgSend`/`MsgReceive`/`MsgReply`.
- **User events:** `TraceEvent(_NTO_TRACE_INSERTUSRSTREVENT, …)` carries span markers — no special ability required to insert them.
- **Interrupts and kernel calls:** `INT_ENTR`/`INT_EXIT` pairs and QNX 8.0's single `INT_DELIVER` events; `KER_CALL`/`KER_EXIT` pairs.

Details and every verified source: [docs/QNX_INTEGRATION.md](docs/QNX_INTEGRATION.md).

## Public demo

A read-only hosted copy can be deployed to any small Ubuntu 24.04 VPS with one command: see [docs/guides/DEPLOY.md](docs/guides/DEPLOY.md).

## Documentation

[Architecture](docs/ARCHITECTURE.md) · [QNX integration](docs/QNX_INTEGRATION.md) · [Technical decisions](docs/TECHNICAL_DECISIONS.md) · [Implementation status](docs/IMPLEMENTATION_STATUS.md) · [Risks](docs/RISKS.md) · [Competition research](docs/COMPETITION_RESEARCH.md) · [Judging scorecard](docs/JUDGING_SCORECARD.md) · [Submission checklist](docs/SUBMISSION_CHECKLIST.md) · [Security](SECURITY.md)

## License

Apache-2.0. See [LICENSE](LICENSE).
