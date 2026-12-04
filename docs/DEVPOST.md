# Devpost submission text

Source for the fields of the Devpost project page. Every number here comes from the committed traces and evidence files; re-check them with the commands in [evidence/QNX_CAPTURE.md](evidence/QNX_CAPTURE.md) before pasting.

## Project name

Critical Instant

## Elevator pitch (≤ 200 characters)

Turns a QNX 8.0 kernel trace into evidence: which deadline was missed, which thread caused it, the exact trace window that proves it, and where the trace could not see.

## Category

Developer Tooling & Host Tools

## Built with

`qnx` · `c` · `qcc` · `tracelogger` · `typescript` · `node.js` · `react` · `vite` · `canvas` · `model-context-protocol` · `claude-api`

## "Try it out" links

- Live demo (runs in the browser): https://duongnq2798.github.io/critical-instant/
- https://github.com/duongnq2798/critical-instant
- Codelab: https://github.com/duongnq2798/critical-instant/blob/main/docs/guides/CODELAB.md

## About the project (paste below this line)

---

## Inspiration

Real-time systems fail in time, not in logic. When a 1 kHz control loop misses its deadline, the bug is rarely in the loop. Usually a higher-priority thread, an interrupt burst or a slow message-passing server is in the way. QNX already records all of this in its kernel trace. The hard part is reading tens of thousands of events to link one late cycle to its cause.

Real-time theory has a name for the worst moment a task can face: the **critical instant** (Liu & Layland, 1973). It is the moment a task is released together with every higher-priority task. We wanted a tool that finds those moments in a real trace and shows them to you.

## What it does

You wrap a deadline-bound code path in two probe macros, capture with the stock `tracelogger`, and run `instant analyze`:

```c
#include "instant_probe.h"
INSTANT_BUDGET("control_cycle", 400);      // µs
INSTANT_BEGIN("control_cycle"); do_control(); INSTANT_END("control_cycle");
```

Critical Instant then:

- **Measures every instance against its budget.** The probes are `TraceEvent(_NTO_TRACE_INSERTUSRSTREVENT, …)` user events, so the timing comes from the kernel's own clock.
- **Explains each miss.** For the worst miss it splits the time into RUNNING, READY (runnable but no CPU) and SEND/REPLY-blocked, and lists who ran on which CPU in that window. Every claim links to the exact trace window.
- **Runs 9 rules:** timing budget, scheduling latency, priority anomaly, starvation, IPC blocking, interrupt latency, CPU saturation, release jitter, and **trace gaps** (see below).
- **Pairs message passing exactly.** The kernel's COMM events name both ends of every `MsgSend`: `SND_MESSAGE` and `REC_MESSAGE` share an rcvid, and `REPLY_MESSAGE` names the client thread. Critical Instant pairs each client with the server thread that received the message and measures every round trip the trace fully observed. For a p99 round trip it shows what the server did meanwhile: ran its handler, sat READY while another thread held the CPU, or went back to `MsgReceive()` and deferred the reply. The timeline draws each exchange as an arrow, and `instant compare` checks round-trip p99 per client → server pair.
- **Follows multi-hop chains.** When a server sends its own message while serving one, Critical Instant links that hop to the message it was serving: the thread's most recent receive, if it was a message (not a pulse) and was not yet replied. It follows the chain to the last server and says what that server did. On the real captures this works for unmodified QNX system processes too: `io-sock` → `io-usb-otg` → `procnto`, and a process being loaded → `procnto` → `devb-eide`.
- **Shares the verdict.** Diagnostics exports a Markdown evidence report and a 1200×630 PNG evidence card for a chat, issue or pull request. Every number and the budget line on the card come from the trace, and its provenance is printed on it, so a synthetic trace can never pass as a capture. A first-visit path on the home page walks a newcomer through four stops: the worst miss, the investigation, the regression gate and the evidence card.
- **Gates CI.** `instant compare baseline.txt candidate.txt` matches threads across boots and exits with code 1 on a timing regression. It also lines up multi-hop chains across the two runs (servers matched by name, since pids change between boots) and compares each hop's round-trip p99. Chain hops count toward the verdict only with `--gate-chains`, because a few-second capture often holds only a handful of exchanges per hop.
- **Explains itself to a newcomer.** A Story page tells the QNX captures in five plain scenes: the deadline, the misses as 100 squares, who went ahead of the control loop (two checkout counters), the fix (three small priority maps on one scale, where the new load threads move from inside the control loop’s ring to outside it), and an honest answer to "is it fixed?". That last scene plots the regression and the fix against the spread between two runs of the unchanged code, so VM noise is visible instead of hidden: the regression lands above it on all 3 measures, the fix inside or below it on 2 of 3. Every number on the page is computed by the engine at build time, and a test fails if the committed story data drifts from it. Trade words (READY, priority, p99, unobserved) are dotted and explained in one sentence on hover or tap, and the home page opens with one generated sentence: what the control loop had to meet, how long it waited, and who went first.
- **Shows it all in a web workspace.** It has a budget line (one bar per instance against the budget), a zoomable timeline of thread states, CPUs and interrupts, per-thread latency, and the regression gate. **[Try it live](https://duongnq2798.github.io/critical-instant/):** the whole engine runs in your browser, so you can drop in your own traceprinter output and it is never uploaded.
- **Investigates with AI, and checks every claim.** `instant investigate` lets Claude walk the trace through read-only tools and write a cause report. Every factual claim in the report carries an assertion (a thread's READY time in a window, a span's duration, a miss count, who preempted whom) that the engine recomputes from the trace. It is marked verified, contradicted (with the real value) or not checkable. A wrong number is struck through, not hidden. The summary, the cause statement and the interpretation are Claude’s own words and are labelled "not checked".
- **Watches budgets live on the target.** `instant-rm` is a QNX resource manager that serves `/dev/instant`. Instrumented programs report each finished span with one `write()`, and `cat /dev/instant` prints count, misses, p99 and max per span. No trace session is needed. On the host, `ssh target cat /dev/instant | instant live - --fail-on-miss` turns it into a gate.
- **Answers AI assistants** through a read-only MCP server (including `verify_claims`) and a Claude Code skill.

Every finding states its confidence and why. Every screen and report labels where the trace came from: **QNX capture** or **synthetic**.

## The critical instant

Liu & Layland (1973) showed that a periodic task's worst response time comes when it is released together with every higher-priority task: its **critical instant**. Critical Instant looks for that moment in a real trace, and the home page and the Critical instant view open on it.

- **Which run it shows.** Of the fully observed misses (no silent gap inside), the one in which the most application threads at or above the victim's priority ran while it waited for a CPU. Ties go to the longer wait, then to the earlier run. The page prints this rule and how many misses share the same contenders. On the QNX 8.0 regression capture it picks a `control_cycle` run that waited 2,108.8 µs for a CPU and finished after 3,555.1 µs (8.9× its budget): `sensor` held a CPU, then the priority-55 `load1` and `load2`, both absent from the baseline build. 24 of 407 fully observed misses had all three.
- **The orrery.** Each thread sits on an orbit set by its priority, closer to the microkernel at the centre the higher it is; `procnto`'s own threads have an inner ring. Two arms, one per CPU, point at the thread each CPU ran at that moment. The victim's run is drawn around the rim as RUNNING and READY arcs against its budget, and the outer ring holds all 2,950 runs of the span (red over budget, grey bands where no CPU recorded anything). It replays slowed down (970× on this capture), and you can pause it and drag through the run by hand. A ledger beside it adds up, in µs measured from the trace, who held the CPUs while the victim waited.
- **What it will not claim.** In that capture an idle thread ran for 1,047 µs on one CPU while `control` was READY. The page says so and says the trace does not record why. On a VM the likely cause is the hypervisor, but the tool does not guess. Time with no event on any CPU is counted as unobserved, never handed to a thread.
- **Across the product.** A finding's "Open this instant" link opens the run at that finding's time; a trace you drop in assembles its orrery from the engine's real stages before it opens; and the PNG evidence card draws the same orrery at the longest stretch where the victim waited while every CPU ran a thread at or above its priority.

## How we built it

- **On the target (C, QNX 8.0):** `instant_probe.h` and a demo workload. It has a 1 kHz, priority-50 control loop with a 400 µs budget that calls a sensor server with `MsgSend` every cycle (`ChannelCreate`/`MsgReceive`/`MsgReply`), plus optional priority-55 load threads that cause a regression. It builds with `qcc` from SDP 8.0 for x86_64 and aarch64le with 0 warnings under `-Wall -Wextra`.
- **On the host (TypeScript, Node ≥ 22):**
  - a `traceprinter` parser (multi-line parameters, 32/64-bit cycle counters, header keys);
  - a thread-state model rebuilt from `THREAD` events;
  - the rules engine, the regression diff, Markdown reports, an HTTP API and an MCP server.
- **Web (React + Vite):** a canvas timeline that renders the full 97,744-event regression capture, and an SVG budget line computed entirely from the trace.
- **Investigator (Claude API):**
  - `claude-opus-5-5` with adaptive thinking, run through the Anthropic SDK's Tool Runner.
  - Its tools are the engine's own query functions. The last tool, `submit_report`, runs the verifier and allows one correction round.
  - The web timeline's A/B cursor readout uses the same `window_stats` code. What you measure by hand and what the AI claims cannot disagree.
- **Resource manager (C, QNX 8.0):** `instant-rm` uses the `iofunc`/`dispatch` framework (`resmgr_attach`, `io_read`, `io_write`) to register `/dev/instant`.
- **Real target:** we installed QNX SDP 8.0 and built a QNX 8.0 x86_64 image with `mkqnximage`. We booted it in VirtualBox and captured two 4-second traces with the instrumented kernel. Both are committed to the repo and load in the web app.

## Challenges we ran into

**Real traces didn't match the docs.** The engine was first written from the QNX documentation and from synthetic traces. The first real QNX 8.0 capture exposed three differences:

1. Thread names arrive as `PROCESS:PROCTHREAD_NAME`.
2. Probe strings are quoted: `STR:"INST|B|control_cycle", d0:…`.
3. Interrupts are single `INTERRUPT:INT_DELIVER` events, not entry/exit pairs.

All three are fixed and pinned by a test that uses an excerpt of the real trace.

**Time the trace never saw.** In the baseline capture, **118 stretches of at least 5 ms had no event on any CPU, adding up to 2.26 s of 4.06 s**. A running QNX system is never that quiet: the hypervisor had descheduled the VM. A naive tool would blame whatever thread was RUNNING across the gap. Critical Instant now reports this as a first-class finding (`trace-gaps`), draws those stretches as a hatched "unobserved" band, and lowers its confidence in any timing finding that overlaps them. When the worst miss falls in a gap, it explains the worst *observed* miss instead.

## Accomplishments that we're proud of

On the real QNX 8.0 captures:

- `instant compare baseline regression` → **FAIL, exit code 1, 20 regressions**:
  - `control_cycle` budget violation rate: 7.0 % → 14.1 %;
  - sensor thread READY latency p99: 180.7 µs → 2.80 ms;
  - control → sensor `MsgSend` round trip p99: 162.6 µs → 403.7 µs. The regression run has 2,950 exchanges paired from COMM events; round trips with a silent gap inside are left out.
- Multi-hop chains on QNX's own servers, not only on our demo. In the regression capture, `io-sock`'s USB poll thread calls `io-usb-otg`, which calls `procnto` while serving it: 8 of its 76 messages carried 40 nested sends to `procnto`. For the p99 `io-sock` → `io-usb-otg` round trip (356.7 µs), the tool names the end of the chain, `procnto`'s pool thread, and how long it ran. Across the chains in that capture, the `procnto` hop takes 31–43 % of the outer round trip.
- Exact pairing replaced a guess. Before, the server was taken to be whichever thread ran during the wait. On the regression capture that guess named the wrong server for 7 of 10 blocked threads. For example, it blamed the control loop, which owns no channel, for four idle shells. Now the server comes from the trace, or the finding says the send happened before the capture started.
- **The fix, captured on the same VM.** Load threads moved to priority 45, below control, and the sensor's work restored. In the fully observed misses the sensor is again the only application thread at or above control's priority, and control's READY time in those misses fell from 81.9 ms to 29.8 ms. The gate still fails: an unchanged baseline re-run also fails against the first baseline (25 regressions), so on this VM run-to-run noise is larger than the gate's 20 % tolerance. We did not loosen the threshold, and we publish all four captures ([evidence](evidence/QNX_CAPTURE.md)).
- Regression run: of 416 budget misses, 9 overlap silent gaps and are reported as unobserved. The worst instance (106.14 ms) is one of them. The worst observed miss (4.94 ms) is shown with its state breakdown and the threads that ran beside it.
- The tool says what it does not know, instead of inventing a cause.
- `/dev/instant` on the same target agreed exactly with the demo's own counters: 3001 cycles, 291 misses, worst 3584 µs. In the run shown in the video: 3000 cycles, 286 misses, worst 4155 µs on both sides. The kernel trace shows QNX priority inheritance at work. `instant-rm` runs at priority 10, yet it handled all 1064 reports at priority 50, the control loop's priority ([evidence](evidence/QNX_DEV_INSTANT.md)).

The AI investigator, measured ([evidence](evidence/INVESTIGATE_EVAL.md)):

- **Simulator scenarios:** on 8 scenarios with a known injected fault, the reported cause matched every time. 78 claims were verified and none contradicted. Total cost: $0.99.
- **Real QNX regression capture:**
  - First run: 13 of 13 claims verified, for $0.22. It identified the sensor server doing more work per request, but not the priority-55 load threads.
  - Second run, after the investigator's tools gained miss contention across all misses: 26 of 26 claims verified, for $0.46. It named the priority-55 load threads (not in the baseline, present in 61 and 53 misses) and put the largest overruns on unobserved time. It measured the sensor's slowdown (round trip p99 163 to 404 µs) but read it as VM stalls, not more work.
  - Neither run names both changes on its own. We publish both as recorded.

## What we learned

- Kernel traces are ground truth only for the time they cover. Measuring the coverage is part of the analysis.
- On a VM, absolute timings mostly measure the hypervisor. These traces prove that capture → analysis works on real QNX output. They do not measure QNX's real-time performance.
- A regression gate is only as good as its baseline's repeatability. Two runs of the same code on our VM fail the gate against each other, so before gating on timing, capture the baseline twice and check that it passes against itself.
- QNX's message passing makes causes traceable: the kernel trace records both ends of every message, so a REPLY-blocked client points straight at the server it waits on. Guessing the server from whoever ran at the time is wrong more often than it is right.

## What's next for Critical Instant

- Capture on real hardware (Raspberry Pi 4/5) or a VM with dedicated cores, where timings reflect QNX itself.
- Live streaming from `tracelogger` to the workspace during a run.

## Honesty notes

- The demo traces named `Synthetic · …` are generated by Critical Instant's own scheduler simulator and are labelled as such everywhere.
- The two `QNX 8.0 capture · …` traces were recorded on QNX 8.0 in VirtualBox on Windows with Hyper-V; see [evidence](evidence/QNX_CAPTURE.md) for commands and sha256 values.
- The Investigate view on the public demo shows **recorded** runs (model, date, cost and every tool call kept in `examples/investigations`). The demo is read-only and holds no API key, so it cannot start new runs.

---

## Additional info (for judges)

**Is your project new?** New. First commit: 2026-11-30.

**Existed before?** N/A

**Category:** Developer Tooling & Host Tools

**Repository:** https://github.com/duongnq2798/critical-instant

### Build and run instructions

QNX version: QNX 8.0 (SDP 8.0, QNX Everywhere non-commercial licence).
Target: QNX 8.0 x86_64 image built with `mkqnximage --type=vbox --arch=x86_64 --cpu=2 --ram=1G`, run in VirtualBox 7.2. The on-target code also builds for aarch64le (Raspberry Pi 4/5) but has not been run on a Pi yet.
Toolchain: qcc (gcc 12.2, `gcc_ntox86_64` / `gcc_ntoaarch64le`).

On the build host:

    source ~/qnx800/qnxsdp-env.sh
    cd runtime/qnx-agent && make ARCH=x86_64

On the target (root), after copying `build/x86_64/instant-demo` and `scripts/instant-capture.sh`:

    INSTANT_OUT=/dev/shmem ./instant-capture.sh baseline   4 ./instant-demo -d 3
    INSTANT_OUT=/dev/shmem ./instant-capture.sh regression 4 ./instant-demo -d 3 -L 55 -n 2 -b 700 -w 90

Live budgets without a trace session (also copy `build/x86_64/instant-rm`):

    ./instant-rm &
    ./instant-demo -d 3 -r -L 55 -n 2 -b 700 -i 15000 -w 90
    cat /dev/instant

On the analysis host (Windows, macOS or Linux; Node >= 22.18, pnpm):

    pnpm install && pnpm test
    node packages/cli/src/main.ts analyze regression.txt
    node packages/cli/src/main.ts compare baseline.txt regression.txt   # exit 1 on regression
    pnpm build:web && pnpm api                                         # http://127.0.0.1:8787

Step-by-step codelab: docs/guides/CODELAB.md. Full capture guide: docs/guides/CAPTURE.md. Evidence: docs/evidence/QNX_BUILD.md, docs/evidence/QNX_CAPTURE.md.

### How the project meets the main technology requirement

Critical Instant is a host-based tool for QNX 8.0 development, and its on-target part runs on QNX 8.0.

- **QNX SDP 8.0 / qcc:** builds `runtime/qnx-agent/src/instant_demo.c` for x86_64 and aarch64le, 0 warnings; the output links the QNX loader `ldqnx-64.so.2` (docs/evidence/QNX_BUILD.md).
- **mkqnximage:** builds the QNX 8.0 x86_64 VirtualBox image used for the captures.
- **Instrumented kernel + tracelogger + traceprinter (System Analysis Toolkit):** produce the kernel traces that are the tool's input (`runtime/qnx-agent/scripts/instant-capture.sh`). Five real captures are committed (baseline, regression, fix, a baseline re-run, and the `/dev/instant` run): `examples/traces/qnx80-vbox-*.txt.gz`.
- **TraceEvent user events:** `runtime/qnx-agent/include/instant_probe.h` wraps `TraceEvent(_NTO_TRACE_INSERTUSRSTREVENT, …)` to mark the start, end and budget of a deadline-bound code path.
- **Resource manager:** `runtime/qnx-agent/src/instant_rm.c` registers `/dev/instant` with `resmgr_attach` and the `iofunc`/`dispatch` layer, and serves reads and writes. It ran on the QNX 8.0 target (docs/evidence/QNX_DEV_INSTANT.md).
- **Neutrino message passing:** the demo's control loop calls a sensor server with `ChannelCreate` / `ConnectAttach` / `MsgSend` / `MsgReceive` / `MsgReply`. The analysis pairs every message with its receiving server thread from the kernel's `COMM` events (`SND_MESSAGE` / `REC_MESSAGE` by rcvid, `REPLY_MESSAGE` / `MSG_ERROR` by client thread), measures round trips, and shows whether the server ran, was preempted or deferred its reply. It links nested sends to the message being served (using `REC_MESSAGE` and `REC_PULSE` to know what each server thread received last) and follows multi-hop chains such as `io-sock` → `io-usb-otg` → `procnto` (`packages/trace-engine/src/model.ts`, `analyze.ts`).
- **Kernel trace semantics on the host:** `packages/trace-engine/src/parse.ts` parses traceprinter output (64-bit cycle counters, multi-line parameters); `model.ts` rebuilds thread states from `THREAD` events and reads QNX 8.0's `PROCESS:PROCTHREAD_NAME` and `INTERRUPT:INT_DELIVER` events.
- **Results on the real traces:** `instant compare` fails the regression with exit code 1 (control_cycle budget violation rate 7.0 % → 14.1 %), and the `trace-gaps` rule reports the time the VM was descheduled. Both multi-hop chains are matched across the two boots. Only one hop has the 20 exchanges per side needed to compare it: `io-usb-otg` → `procnto`, whose p99 went from 85.2 µs to 114.1 µs (1.34×). It is reported but not gated by default; with `--gate-chains` the check counts 21 regressions instead of 20.

**AI tools used:** Claude Code (Anthropic Claude) to build it. The product itself calls the Claude API (`claude-opus-5-5`) in `instant investigate`; that feature is optional and every other feature works without a key. The demo video's narration voice was generated with ElevenLabs and its background music with Eleven Music.

**Codelab:** https://github.com/duongnq2798/critical-instant/blob/main/docs/guides/CODELAB.md
