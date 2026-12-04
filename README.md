# Critical Instant

**Which thread broke your deadline?**

Critical Instant turns QNX 8.0 kernel traces into answers. Wrap a deadline-bound code path in two probe macros, capture with the stock `tracelogger`, and Critical Instant tells you every time the budget was missed, the exact window it happened in, and which threads held the CPUs instead — with evidence you can click through, not a guess.

**[Try it in your browser](https://duongnq2798.github.io/critical-instant/)** (no install; the engine runs in the page, and a trace you add is never uploaded) · **[2½-minute video](https://youtu.be/9hbdLSTIGXU)** · **[Codelab](docs/guides/CODELAB.md)**

[![The critical instant of the QNX 8.0 regression capture: while control waited 2,108.8 µs for a CPU, sensor, load1 and load2 held the two CPUs](docs/evidence/orrery-qnx-regression.png)](https://duongnq2798.github.io/critical-instant/#/t/qnx-regression/instant?base=qnx-baseline)

_The critical instant of the real QNX 8.0 regression capture. Orbits are priorities, the two arms are the two CPUs, the rim is one `control_cycle` run against its 400 µs budget, and the ledger on the right adds up who held the CPUs while `control` waited. [Why the name](#why-the-name)._

On a real QNX 8.0 capture ([how it was captured](docs/evidence/QNX_CAPTURE.md)):

```
$ instant analyze examples/traces/qnx80-vbox-regression.txt.gz
4.00 s · 2 CPU · 97,744 events · 124 threads · health 0/100
■ CRITICAL "control_cycle" exceeded its 400.0 µs budget 416× (14.1%)
  Worst instance took 106.14 ms, but most of its overrun lies in unobserved time. The worst
  observed miss took 4.94 ms (12.36× budget) on instant-demo/control [794651:3]. Most of the
  instance was spent RUNNING; the work itself got longer. […] 9 of the 416 misses overlap
  silent gaps in the trace, where no CPU recorded any event; that time was not observed and
  cannot be attributed to a thread.
  ↳ span instance 4.94 ms @ 2.04 s–2.05 s = 12.36× budget
  ↳ worst instance 106.14 ms, mostly unobserved @ 3.84 s–3.94 s = 96.81 ms in gaps

$ instant compare examples/traces/qnx80-vbox-baseline.txt.gz examples/traces/qnx80-vbox-regression.txt.gz ; echo $?
Critical Instant regression check FAIL
  ▲ span control_cycle budget violation rate: 7.0 → 14.1 (2.00×)
  ▲ instant-demo/sensor #2 ready latency p99: 180.7 µs → 2.80 ms (15.50×)
  ▲ ipc instant-demo/control #3 -> instant-demo/sensor roundTrip p99: 162.6 µs → 403.7 µs (2.48×)
  …20 regressions

Multi-hop message chains (not gated; --gate-chains to gate)
  io-sock/iousb_poll_tq #34 -> io-usb-otg/usbdi_resmgr -> procnto-smp-instr/proc_pool_thread  (4 → 6 exchanges)
    hop 1 p99 405.2 µs (4) → 265.1 µs (6): too few exchanges to compare
    hop 2 p99 85.2 µs (20) → 114.1 µs (30): 1.34× worse (not gated)
1
```

The capture ran on QNX 8.0 in VirtualBox, so part of the time belongs to the hypervisor. Critical Instant measures that time and refuses to blame a thread for it.

**The fix, on the same VM.** We then put the load threads below the control loop (priority 45) and restored the sensor's work, and captured again. In the fully observed misses, the sensor is again the only application thread at or above control's priority, and control waited for a CPU 29.8 ms in total instead of 81.9 ms. The gate still says FAIL, and so does an unchanged baseline re-run against the first baseline: on this VM, two runs of the same code differ by more than the gate's 20 % tolerance. We left the threshold alone; a clean before-and-after needs real hardware. All four captures and every compare result are in [the capture evidence](docs/evidence/QNX_CAPTURE.md#the-fix-run-recorded-2026-12-03). The repo also bundles **synthetic** traces from its own scheduler simulator; every screen and report labels which is which.

The **Evidence card** button on Diagnostics exports the same verdict as a PNG for a chat, issue or pull request. This one comes from the regression capture above:

![Evidence card for the QNX 8.0 regression capture: 416 of 2,950 control_cycle runs over the 400 µs budget](docs/evidence/evidence-card-qnx-regression.png)

## Why the name

In real-time scheduling theory, the **critical instant** (Liu & Layland, 1973) is the moment a task is released at the same time as every higher-priority task. That is when its response time is at its worst. If a task meets its deadline at its critical instant, it meets it always.

That is the moment this tool looks for. Of the fully observed misses of a span (no silent gap inside), the Critical instant view opens the one in which the most application threads at or above the victim's priority ran while it waited for a CPU; ties go to the longer wait. On the QNX 8.0 regression capture that is a `control_cycle` run that waited 2,108.8 µs for a CPU and took 3,555.1 µs (8.9× its budget) while `sensor`, then the priority-55 `load1` and `load2` (both new in that build) held the CPUs. 24 of 407 fully observed misses had all three. An idle thread also ran for 1,047 µs while `control` was READY; the view says so and says the trace does not record why, and time with no event on any CPU is counted as unobserved instead of handed to a thread. In the synthetic demo regression, two priority-55 camera workers wake in phase with the priority-50 control loop, and each miss lands on one of those instants.

## Why this matters

Real-time systems on QNX — motor control, ADAS, robotics, medical devices — fail in time, not in logic. When a 1 kHz loop misses its deadline, the cause is almost never in the loop: a higher-priority thread, an interrupt burst, a slow message-passing server. QNX already records all of this in its kernel trace (THREAD state changes, IPC, interrupts, kernel calls). The hard part is reading tens of thousands of events to connect a symptom to its cause, and noticing when a commit made timing worse.

Critical Instant does that reading deterministically:

| Question | How Critical Instant answers it |
|---|---|
| Did my code meet its budget? | `INSTANT_BEGIN/END` probes emit user events through `TraceEvent()`; every instance is measured against its declared budget. |
| Why did this run miss? | For the worst instance it measures how long the thread was READY vs SEND/REPLY-blocked vs RUNNING, then lists who ran on which CPU during that window. |
| Is anything waiting too long for a CPU? | READY→RUNNING scheduling latency per thread (p50/p99/max), severity scaled by priority rank. |
| Where does message passing hurt? | Every `MsgSend` is paired with the server thread that received it, from the kernel's COMM events (by rcvid). For a p99 round trip it shows what the server did: ran its handler, sat READY while something else held the CPU, or went back to `MsgReceive()` and deferred the reply. When the server was itself waiting on another server, it follows the chain hop by hop (client → server → that server's server) and says what the last one did. |
| Did this change make timing worse? | `instant compare` matches threads across boots and fails CI on regressions. It also lines up multi-hop message chains and compares each hop (`--gate-chains` to gate them). |
| How do I show someone? | Diagnostics exports a Markdown evidence report and a 1200×630 PNG evidence card, both drawn from the trace's own numbers. A synthetic trace says SYNTHETIC on the card. |

## What's in the box

| Piece | Path | Status |
|---|---|---|
| Trace engine — traceprinter parser, thread-state model, 9 analysis rules, regression diff, reports | [`packages/trace-engine`](packages/trace-engine) | ✅ tested |
| CLI — `analyze`, `report`, `compare` (CI gate), `sample`, `doctor`, `serve` | [`packages/cli`](packages/cli) | ✅ |
| Web workspace — diagnostics, budget line, timeline explorer, threads, regression gate, library, and [**The story**](https://duongnq2798.github.io/critical-instant/#/story): the three QNX captures told in five scenes for a reader who has never seen a scheduler | [`apps/web`](apps/web) | ✅ |
| HTTP API (local, optional bearer token) | [`apps/api`](apps/api) | ✅ tested |
| MCP server — read-only tools for AI assistants, including `window_stats` and `verify_claims` | [`packages/mcp`](packages/mcp) | ✅ tested |
| Investigator — Claude reads the trace through read-only tools; every factual claim is recomputed by the engine | [`packages/investigate`](packages/investigate) | ✅ tested; 8 of 8 ground-truth scenarios ([eval](docs/evidence/INVESTIGATE_EVAL.md)) |
| Claude Code skill | [`skills/critical-instant`](skills/critical-instant/SKILL.md) | ✅ |
| On-target resource manager `/dev/instant` (C, QNX 8.0) | [`runtime/qnx-agent/src/instant_rm.c`](runtime/qnx-agent/src/instant_rm.c) | ✅ built with `qcc` for x86_64 and aarch64le; ✅ ran on QNX 8.0 ([evidence](docs/evidence/QNX_DEV_INSTANT.md)) |
| On-target probe header + demo workload (C, QNX 8.0) | [`runtime/qnx-agent`](runtime/qnx-agent) | ✅ builds with `qcc` from SDP 8.0 for x86_64 and aarch64le, 0 warnings ([evidence](docs/evidence/QNX_BUILD.md)); ✅ ran on QNX 8.0 (VirtualBox) and captured real traces ([evidence](docs/evidence/QNX_CAPTURE.md)) |

## Investigate: an AI report where every number is checked

The rules say *what* went wrong. `instant investigate` goes after *why*. Claude (`claude-opus-5-5`) walks the trace through read-only tools: overview, span instances, per-window state time, thread states. It then submits a report in which every factual statement carries a machine-checkable assertion, for example "thread 794651:3 was READY for 4.46 ms between t₁ and t₂". The engine recomputes each assertion from the trace and marks it **verified**, **contradicted** (with the real value) or **not checkable**. If a claim is contradicted, Claude gets one chance to correct it. Any claim still wrong after that stays in the report, struck through. The summary, the cause statement and the interpretation are Claude’s own words and are labelled "not checked".

Excerpt of the latest recorded run ([full run](examples/investigations/qnx-regression-v2.json)):

```
$ instant investigate regression.txt.gz --baseline baseline.txt.gz -o run.json
Investigation of qnx80-vbox-regression.txt.gz (live) vs qnx80-vbox-baseline.txt.gz · claude-opus-5-5 · 22 tool calls · $0.46
  [verified] 416 control_cycle instances exceed the 400 µs budget.
  [verified] 96.81 ms of that worst instance is unobserved.
  [verified] load2 (priority 55, not in the baseline) ran 19.8 ms while control was READY, across 53 misses.
  [verified] load1 (priority 55, not in the baseline) ran 17.1 ms while control was READY, across 61 misses.
  ...
```

- **Measured, not claimed.**
  - On 8 simulator scenarios with a known injected fault, the reported cause matched every time, and none of the 78 claims was contradicted ($0.99 in total).
  - On the real QNX regression capture, the first run (13 of 13 claims verified, $0.22) found the slower sensor server but not the priority-55 load threads. A second run, after the tools gained miss contention, named the load threads (26 of 26 verified, $0.46); it measured the sensor's slowdown but read it as VM stalls. Neither run names both changes on its own; both are published.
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

**https://duongnq2798.github.io/critical-instant/** is the web app built with `VITE_STATIC=1` (`pnpm build:web:static`). There is no server: `packages/trace-engine` runs in a Web Worker. The bundled traces ship with analyses computed by the same engine at build time; a trace you drop into the Trace library is parsed and analyzed in your browser and stays there. It shows the recorded investigations; starting a new one needs a local install with an API key. GitHub Actions rebuilds it on every push to `main` ([pages.yml](.github/workflows/pages.yml)).

A read-only server copy can also be deployed to any small Ubuntu 24.04 VPS with one command: see [docs/guides/DEPLOY.md](docs/guides/DEPLOY.md).

## Documentation

**Start here: [Codelab: from first probe to a failing CI gate](docs/guides/CODELAB.md)** (5 minutes without a target, 15 with one).

[Architecture](docs/ARCHITECTURE.md) · [QNX integration](docs/QNX_INTEGRATION.md) · [Technical decisions](docs/TECHNICAL_DECISIONS.md) · [Implementation status](docs/IMPLEMENTATION_STATUS.md) · [Risks](docs/RISKS.md) · [Competition research](docs/COMPETITION_RESEARCH.md) · [Judging scorecard](docs/JUDGING_SCORECARD.md) · [Submission checklist](docs/SUBMISSION_CHECKLIST.md) · [Security](SECURITY.md)

## License

Apache-2.0. See [LICENSE](LICENSE).
