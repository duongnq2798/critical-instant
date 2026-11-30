# Find the thread that broke your deadline on QNX 8.0

For a guided first run with expected outputs, see the [codelab](CODELAB.md).

A step-by-step guide: instrument a periodic task, capture a kernel trace on QNX 8.0, and use Critical Instant to explain each deadline miss and to block regressions in CI.

**Prerequisites**
- QNX SDP 8.0 (free non-commercial licence via [QNX Everywhere](https://qnx.software/en/developers/get-started/qnx-everywhere))
- A QNX 8.0 target: a QEMU x86_64 image, or a Raspberry Pi 4/5
- Node.js ≥ 22.18 and pnpm on the host

> Status: steps 2–4 were run end to end on QNX 8.0 x86_64 in VirtualBox on 2026-11-30 ([evidence](../evidence/QNX_CAPTURE.md)); there, `/data` was too small, so `INSTANT_OUT=/dev/shmem` was set for the capture script. Example outputs further down come from the simulated demo traces, as labelled. The Raspberry Pi path builds but has not been run.

## 1. Instrument the deadline-bound code

`instant_probe.h` is header-only. Each macro is one `TraceEvent(_NTO_TRACE_INSERTUSRSTREVENT, …)` call; inserting user events requires no special ability.

```c
#include "instant_probe.h"

INSTANT_BUDGET("control_cycle", 400);     /* declare the budget once, in µs */
for (;;) {
    clock_nanosleep(CLOCK_MONOTONIC, TIMER_ABSTIME, &next, NULL);
    INSTANT_BEGIN("control_cycle");
    read_sensors();                   /* MsgSend() to the sensor server */
    compute_and_actuate();
    INSTANT_END("control_cycle");
}
```

## 2. Build for the target

```sh
source ~/qnx800/qnxsdp-env.sh
cd runtime/qnx-agent
make ARCH=x86_64          # QEMU;  ARCH=aarch64le for Raspberry Pi
```

## 3. Capture a baseline and a regression

Copy `build/<arch>/instant-demo` and `scripts/instant-capture.sh` to the target, then as root:

```sh
./instant-capture.sh baseline   4 ./instant-demo -d 3
./instant-capture.sh regression 4 ./instant-demo -d 3 -L 55 -n 2 -b 700 -w 90
```

The script runs `tracelogger -s 4 -w -f /tmp/<name>.kev`, starts the workload, then converts with `traceprinter -f … -o /tmp/<name>.txt`. The regression run adds two load threads at priority 55 — above the control loop's 50 — and makes the server slower.

## 4. Explain the misses

```sh
instant analyze regression.txt
```

For each budget miss Critical Instant reports how much of the instance the control thread spent READY (waiting for a CPU), REPLY-blocked (waiting on the server) or RUNNING, and lists the threads that ran on each CPU in that window.

In the web workspace (`instant serve`), click a red bar on the budget line. The timeline opens on that window, with the evidence outlined.

## 5. Gate regressions in CI

```sh
instant compare baseline.txt regression.txt --tolerance 0.2 -o timing-gate.md
echo $?    # 1 = regression
```

## 6. Ask an AI assistant, with evidence

Register the MCP server (see `examples/mcp/claude_mcp.json`) and ask: *"Analyze traces/regression.txt and explain finding F001 using who_ran on its window."* The tools only return what is in the trace.
