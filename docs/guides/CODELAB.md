# Codelab: from first probe to a failing CI gate on QNX 8.0

**Time:** 15 minutes with a QNX 8.0 target, or 5 minutes for Part 1 alone (no target needed).

You will:

1. read a real QNX 8.0 kernel trace and find out why a 1 kHz control loop missed its 400 µs deadline;
2. turn a timing regression into a failing CI job;
3. add the same probes to your own code, capture on your target, and gate on it;
4. watch budgets live on the target through `/dev/instant`, a QNX resource manager.

Every output shown below was produced by the commands above it, either on the host on 2026-12-01 from a fresh clone, or on the QNX 8.0 target recorded in [the evidence files](../evidence). Long outputs are cut and marked `…`.

## What you need

| For | You need |
|---|---|
| Part 1 (host only) | Node.js ≥ 22.18, pnpm 10, git. Windows, macOS or Linux. |
| Parts 2–4 (your target) | QNX SDP 8.0 (free non-commercial licence from [QNX Everywhere](https://qnx.software/en/developers/get-started/qnx-everywhere)), and a QNX 8.0 target you are root on: a QEMU or VirtualBox image made with `mkqnximage`, or a Raspberry Pi 4/5. |

---

## Part 1: explain a miss in a real QNX trace (5 min, no target)

### 1.1 Install

```sh
git clone https://github.com/duongnq2798/critical-instant
cd critical-instant
pnpm install          # about 30 s
pnpm test             # 55 tests
alias instant="node $PWD/packages/cli/src/main.ts"
```

In PowerShell, use `function instant { node "$PWD/packages/cli/src/main.ts" @args }` instead of the alias. Node runs the TypeScript directly; there is no build step.

### 1.2 Look at the trace

The repo ships two 4-second traces captured on QNX 8.0 in VirtualBox ([how](../evidence/QNX_CAPTURE.md)). Both come from the same demo program. It has a 1 kHz control loop at priority 50 with a 400 µs budget, which calls a sensor server with `MsgSend()` every cycle. The regression run makes the server do more work per request and adds two load threads at priority 55.

```
$ instant analyze examples/traces/qnx80-vbox-regression.txt.gz
Critical Instant · examples/traces/qnx80-vbox-regression.txt.gz
provenance LIVE
4.00 s · 2 CPU · 97,744 events · 124 threads · health 0/100
span control_cycle n=2950 p50 323.2 µs p99 1.54 ms max 106.14 ms budget 400.0 µs violations 416
…
■ CRITICAL "control_cycle" exceeded its 400.0 µs budget 416× (14.1%) [F001 · timing-budget · 95% confidence]
  Worst instance took 106.14 ms, but most of its overrun lies in unobserved time. The worst observed miss
  took 4.94 ms (12.36× budget) on instant-demo/control [794651:3]. Most of the instance was spent RUNNING;
  the work itself got longer. … 9 of the 416 misses overlap silent gaps in the trace, where no CPU recorded
  any event; that time was not observed and cannot be attributed to a thread.
  ↳ span instance 4.94 ms @ 2.04 s–2.05 s = 12.36× budget
  …
■ CRITICAL instant-demo/sensor [794651:2] waits up to 2.80 ms for a CPU [F002 · scheduling-latency · 90% confidence]
  READY→RUNNING latency p99 2.80 ms, p50 65.6 µs over 56 wakeups (threshold 200.0 µs). …
  ↳ ran during window: instant-demo/load1 [794651:4] prio 55 @ 4.00 s–4.00 s = 738.0 µs on CPU 0
```

Three things to notice:

- **Each finding names a window.** `2.04 s–2.05 s` is where the worst observed miss happened. Every claim comes with its evidence.
- **The worst instance is not the one explained.** The 106 ms instance falls mostly in a stretch where no CPU logged anything: the hypervisor had paused the VM. Critical Instant reports that gap and explains the worst miss it actually observed. It does not blame whatever thread happened to be RUNNING.
- **The sensor server waits for a CPU.** It waits behind the priority-55 load threads, which is one of the two changes in the regression run.

### 1.3 See it in the browser (optional)

```sh
pnpm build:web && pnpm api          # then open http://127.0.0.1:8787
```

Open **QNX 8.0 capture · regression**. On the budget line, each bar is one `control_cycle` instance, and the hatched band is time the trace did not observe. Click a red bar, and the timeline opens on that window with the threads that held the CPUs.

### 1.4 Make it a gate

```
$ instant compare examples/traces/qnx80-vbox-baseline.txt.gz examples/traces/qnx80-vbox-regression.txt.gz
Critical Instant regression check FAIL
19 regression(s): span control_cycle max 79.67 ms → 106.14 ms; span control_cycle budget violation rate 7.0 → 14.1%; …
  ▲ span control_cycle max: 79.67 ms → 106.14 ms (1.33×)
  ▲ span control_cycle budget violation rate: 7.0 → 14.1 (2.00×)
  ▲ instant-demo/control #3 ready latency p99: 594.3 µs → 935.3 µs (1.57×)
  ▲ instant-demo/sensor #2 ready latency p99: 180.7 µs → 2.80 ms (15.50×)
  ▲ instant-demo/sensor #2 CPU: 11.6 → 16.7 (1.43×)
  …
$ echo $?
1
```

Compared with itself, the baseline passes and exits 0:

```
$ instant compare examples/traces/qnx80-vbox-baseline.txt.gz examples/traces/qnx80-vbox-baseline.txt.gz
Critical Instant regression check PASS
No regressions beyond 20% tolerance. 0 improvement(s).
```

Threads are matched across boots by process and thread name, not by pid, so two captures from different runs can be compared. `-o gate.md` writes the same result as a Markdown table for a CI summary, and `--tolerance 0.3` widens the allowed change. Before you gate on timing, capture the baseline twice and compare the two: if an unchanged build fails against itself, the target is too noisy for that tolerance. On our VirtualBox VM it does (25 regressions), which is why the [fix run](../evidence/QNX_CAPTURE.md#the-fix-run-recorded-2026-12-03) cannot pass there. Multi-hop message chains (a server that sends its own message while serving yours) are matched across the two runs and listed hop by hop; add `--gate-chains` to make a slower hop fail the check too. A hop is compared only when both runs have at least 20 exchanges on it.

That exit code is the whole gate. Put it in any CI system. In GitHub Actions:

```yaml
- name: Timing regression gate
  run: node packages/cli/src/main.ts compare traces/baseline.txt traces/candidate.txt -o timing-gate.md
- name: Publish the gate report
  if: always()
  run: cat timing-gate.md >> "$GITHUB_STEP_SUMMARY"
```

This repository's own [CI workflow](../../.github/workflows/ci.yml) runs this gate on the two QNX captures and requires it to fail.

---

## Part 2: instrument your own code (3 min)

[`instant_probe.h`](../../runtime/qnx-agent/include/instant_probe.h) is one header with no dependencies. Each macro is a single `TraceEvent(_NTO_TRACE_INSERTUSRSTREVENT, …)` call, which needs no special ability. The markers are recorded only while a trace is being captured.

```c
#include "instant_probe.h"

INSTANT_BUDGET("control_cycle", 400);          /* once: budget in µs */
for (;;) {
    clock_nanosleep(CLOCK_MONOTONIC, TIMER_ABSTIME, &next, NULL);
    INSTANT_BEGIN("control_cycle");
    read_sensors();                            /* e.g. MsgSend() to a server */
    compute_and_actuate();
    INSTANT_END("control_cycle");
}
```

Use one span name per deadline. Spans can be on any thread, but the begin and end of one instance must be on the same thread: they are paired per thread. Define `INSTANT_PROBES_DISABLED` to compile every probe away.

Build with the SDP. The repo's demo is a complete example, and so is its [Makefile](../../runtime/qnx-agent/Makefile):

```sh
source ~/qnx800/qnxsdp-env.sh
cd runtime/qnx-agent
make ARCH=x86_64        # ARCH=aarch64le for a Raspberry Pi 4/5
```

```
qcc -Vgcc_ntox86_64 -O2 -Wall -Wextra -std=gnu11 -Iinclude -o build/x86_64/instant-demo src/instant_demo.c
qcc -Vgcc_ntox86_64 -O2 -Wall -Wextra -std=gnu11 -Iinclude -o build/x86_64/instant-rm src/instant_rm.c
```

---

## Part 3: capture on the target and gate on it (5 min)

Copy your program (or `build/x86_64/instant-demo`) and [`instant-capture.sh`](../../runtime/qnx-agent/scripts/instant-capture.sh) to the target. Then, as root:

```sh
INSTANT_OUT=/dev/shmem ./instant-capture.sh baseline   4 ./instant-demo -d 3
INSTANT_OUT=/dev/shmem ./instant-capture.sh regression 4 ./instant-demo -d 3 -L 55 -n 2 -b 700 -w 90
```

The script runs `tracelogger -s 4 -w -f <out>/<name>.kev` (4 seconds, wide events), starts your program, waits, and converts the result with `traceprinter`. If your image has no `traceprinter`, copy the `.kev` files to the host and convert them there with the SDP's copy:

```sh
scp root@target:/dev/shmem/baseline.kev root@target:/dev/shmem/regression.kev .
traceprinter -f baseline.kev   -o baseline.txt
traceprinter -f regression.kev -o regression.txt
```

What the demo printed on the target in the recorded run:

```
control: cycles=2948 overruns(>400us)=207 worst=79666 us     (baseline)
control: cycles=3100 overruns(>400us)=457 worst=106145 us    (regression)
```

Then on the host:

```sh
instant analyze regression.txt
instant compare baseline.txt regression.txt ; echo $?     # 1: the regression is caught
```

Commit `baseline.txt` (gzip it; `instant` reads `.gz` directly) next to your code. Then have each hardware-in-the-loop run produce a candidate trace for the gate from Part 1.4.

---

## Part 4: watch budgets live with `/dev/instant` (2 min)

A trace explains one run in detail but needs a capture session. To keep an eye on budgets the rest of the time, run `instant-rm`, a QNX resource manager that serves `/dev/instant`. Programs report each finished span with one `write()` through [`instant_live.h`](../../runtime/qnx-agent/include/instant_live.h):

```c
#include "instant_live.h"

int live = instant_live_open();                            /* -1 if instant-rm is not running */
/* … after each instance: */
instant_live_sample(live, "control_cycle", 400, duration_ns);
```

On the target (recorded run, [evidence](../evidence/QNX_DEV_INSTANT.md)):

```
$ ./instant-rm &
instant-rm: serving /dev/instant (pid 2785303)
$ ./instant-demo -d 3 -r -L 55 -n 2 -b 700 -i 15000 -w 90
control: cycles=3000 overruns(>400us)=286 worst=4155 us
$ cat /dev/instant
# /dev/instant: instant-rm pid 2785303, up 22.4 s; all times in us
# p99 over the last 1024 samples of each span
# span         budget   count misses  miss%     last      p99       max     pid
 control_cycle    400    3000    286   9.53    377.4    587.7    4155.5 2797592
# rejected_lines 0
```

The table agrees with the program's own counters: 3000 cycles, 286 misses and a 4155 µs worst case. The layout fits an 80-column QNX console. `echo R > /dev/instant` resets the counters, and a malformed write is counted in `rejected_lines`, not stored ([evidence](../evidence/QNX_DEV_INSTANT.md)).

From the host, over SSH:

```
$ ssh root@target cat /dev/instant | instant live - --fail-on-miss ; echo $?
Critical Instant live · /dev/instant on the target (instant-rm pid 1785881, up 138.6 s)
■ control_cycle  42 of 1001 over 400 µs (4.20 %)  last 297.4 µs · p99 509.7 µs (last 1024) · max 997.9 µs  pid 2084894
1
```

You can try the parser without a target, on the recorded output: `instant live examples/live/qnx80-vbox-80col.txt`.

One QNX detail: `instant-rm` runs at priority 10, but a kernel trace shows that it handled every report at priority 50, the control loop's priority. QNX gives a server thread the priority of the client whose message it receives. As a result, a low-priority thread cannot delay a report, and the report never runs above the control loop.

---

## Troubleshooting

The first five came up while building this project; the rest are what the tools report in those cases.

| Symptom | Cause and fix |
|---|---|
| `tracelogger` fails or the target's disk fills up | The default output directory is small on `mkqnximage` images. Set `INSTANT_OUT=/dev/shmem` (RAM). |
| `traceprinter: cannot execute - No such file or directory` | The image does not include it. Copy the `.kev` to the host and use the SDP's `traceprinter` (Part 3). |
| Long stretches with no events; findings say "unobserved" | The hypervisor descheduled the VM. That time is real, but the trace did not see it. On a VM, timings mostly measure the hypervisor; use real hardware to measure QNX itself. |
| An SSH session to the target hangs after starting `instant-rm &` | The background process still holds the session's output. Redirect it: `./instant-rm </dev/null >/tmp/instant-rm.log 2>&1 &`. |
| Building your own resource manager: `request for member 'offset' in something not a structure` | Include `<sys/iofunc.h>` before `<sys/dispatch.h>`, so that `RESMGR_OCB_T` is `iofunc_ocb_t`. |
| `trace file … looks binary` | That is a `.kev` file. Convert it with `traceprinter` first. |
| `resmgr_attach` fails | Attaching a path needs root or the `PROCMGR_AID_PATHSPACE` ability. |
| `instant doctor` shows `! qcc on PATH` | You only need the SDP to build and capture. Analysis works without it. Run `source qnxsdp-env.sh` first. |

## Where to go next

- `instant investigate regression.txt --baseline baseline.txt`: Claude writes a cause report in which every number is recomputed from the trace. It needs `ANTHROPIC_API_KEY` and costs about $0.05–0.25 a run on these traces ([evaluation](../evidence/INVESTIGATE_EVAL.md)).
- The MCP server gives the same read-only tools to any AI assistant ([`packages/mcp`](../../packages/mcp)).
- [Capture guide](CAPTURE.md), [QNX integration notes](../QNX_INTEGRATION.md).
