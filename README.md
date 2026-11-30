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
| MCP server — read-only tools for AI assistants, including `window_stats` and `verify_claims` | [`packages/mcp`](packages/mcp) | ✅ tested |
| Investigator — Claude reads the trace through read-only tools; every factual claim is recomputed by the engine | [`packages/investigate`](packages/investigate) | ✅ tested; 8 of 8 ground-truth scenarios ([eval](docs/evidence/INVESTIGATE_EVAL.md)) |
| Claude Code skill | [`skills/critical-instant`](skills/critical-instant/SKILL.md) | ✅ |
| On-target resource manager `/dev/instant` (C, QNX 8.0) | [`runtime/qnx-agent/src/instant_rm.c`](runtime/qnx-agent/src/instant_rm.c) | ✅ built with `qcc` for x86_64 and aarch64le; ✅ ran on QNX 8.0 ([evidence](docs/evidence/QNX_DEV_INSTANT.md)) |
| On-target probe header + demo workload (C, QNX 8.0) | [`runtime/qnx-agent`](runtime/qnx-agent) | ✅ builds with `qcc` from SDP 8.0 for x86_64 and aarch64le, 0 warnings ([evidence](docs/evidence/QNX_BUILD.md)); ✅ ran on QNX 8.0 (VirtualBox) and captured real traces ([evidence](docs/evidence/QNX_CAPTURE.md)) |

## Investigate: an AI report where every number is checked

The rules say *what* went wrong. `instant investigate` goes after *why*. Claude (`claude-opus-5-5`) walks the trace through read-only tools: overview, span instances, per-window state time, thread states. It then submits a report in which every factual statement carries a machine-checkable assertion, for example "thread 794651:3 was READY for 4.46 ms between t₁ and t₂". The engine recomputes each assertion from the trace and marks it **verified**, **contradicted** (with the real value) or **not checkable**. If a claim is contradicted, Claude gets one chance to correct it. Any claim still wrong after that stays in the report, struck through. The summary, the cause statement and the interpretation are Claude’s own words and are labelled "not checked".

Excerpt of the recorded run ([full run](examples/investigations/qnx-regression.json)):

```
$ instant investigate regression.txt.gz --baseline baseline.txt.gz -o run.json
Investigation of qnx80-vbox-regression.txt.gz (live) vs qnx80-vbox-baseline.txt.gz · claude-opus-5-5 · 14 tool calls · $0.22
  [verified] control_cycle exceeded its 400 µs budget 416 times.
  [verified] During the 4.77 ms miss starting at 1560258424 ns, control was READY for 4.46 ms.
  [verified] In that same window, sensor ran for 4.39 ms on CPU 0.
  [verified] 96.81 ms of that worst instance is unobserved.
  ...
```

- **Measured, not claimed.**
  - On 8 simulator scenarios with a known injected fault, the reported cause matched every time, and none of the 78 claims was contradicted ($0.99 in total).
  - On the real QNX regression capture, Claude found one of the two changes the run made: the slower sensor server. It did not name the priority-55 load threads.
  - The exact numbers and limits are in [INVESTIGATE_EVAL.md](docs/evidence/INVESTIGATE_EVAL.md).
- **No key needed to see it.** The recorded runs in [`examples/investigations`](examples/investigations) appear in the web app under Investigate, labelled "Recorded run".
- **Your own runs** need `ANTHROPIC_API_KEY` in your shell and cost about $0.05–0.25 each (measured on the bundled traces). Tools are read-only and the trace never leaves your machine except as tool results sent to the Claude API.
- The same verifier is available to any AI assistant through the MCP tool `verify_claims`.

## Live budgets on the target: `/dev/instant`

A trace explains one run in detail. To watch budgets all the time, run `instant-rm` on the target. It is a QNX resource manager that serves `/dev/instant`. Programs report each finished span with one `write()` ([`instant_live.h`](runtime/qnx-agent/include/instant_live.h)), and anyone can read the result:

```
# on the QNX 8.0 target
$ ./instant-rm &
$ ./instant-demo -d 3 -r -L 55 -n 2 -b 700 -i 15000 -w 90
control: cycles=3001 overruns(>400us)=291 worst=3584 us
$ cat /dev/instant
# span                   budget_us     count   misses   miss%    last_us     p99_us     max_us      pid
  control_cycle                400      3001      291    9.70      374.1      904.1     3584.2  1916956

# on the host: the same table as a CI gate
$ ssh target cat /dev/instant | instant live - --fail-on-miss    # exit 1 on any miss
```

On the QNX target, the kernel trace shows `instant-rm` (priority 10) running at priority 50 every time it handled a report: QNX passes the control loop's priority along with its message. Output, trace and measured cost: [evidence](docs/evidence/QNX_DEV_INSTANT.md).

## Quick start (host: Windows, macOS or Linux)

Requires Node.js ≥ 22.18 (runs TypeScript directly, no build step) and pnpm.

```sh
pnpm install
pnpm test                         # 55 tests: parser (incl. a real QNX 8.0 trace), engine, verifier, investigator, CLI, API, MCP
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

**Start here: [Codelab: from first probe to a failing CI gate](docs/guides/CODELAB.md)** (5 minutes without a target, 15 with one).

[Architecture](docs/ARCHITECTURE.md) · [QNX integration](docs/QNX_INTEGRATION.md) · [Technical decisions](docs/TECHNICAL_DECISIONS.md) · [Implementation status](docs/IMPLEMENTATION_STATUS.md) · [Risks](docs/RISKS.md) · [Competition research](docs/COMPETITION_RESEARCH.md) · [Judging scorecard](docs/JUDGING_SCORECARD.md) · [Submission checklist](docs/SUBMISSION_CHECKLIST.md) · [Security](SECURITY.md)

## License

Apache-2.0. See [LICENSE](LICENSE).
