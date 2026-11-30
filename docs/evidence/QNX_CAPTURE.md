# Evidence: real kernel traces captured on QNX 8.0

Recorded 2026-11-30.

## Target

- QNX 8.0.0 x86_64 image built with `mkqnximage --type=vbox --arch=x86_64 --cpu=2 --ram=1G` from SDP 8.0 ([build evidence](QNX_BUILD.md)).
- Kernel: `procnto-smp-instr` (the instrumented kernel, which can log kernel trace events).
- Hypervisor: VirtualBox 7.2.22 on Windows 10 with Hyper-V active, so VirtualBox runs on the Windows Hypervisor Platform.

```
$ uname -a
QNX instant-qnx 8.0.0 2026/10/30-09:10:05EDT x86pc x86_64
```

## Capture

Run on the target as root, using `runtime/qnx-agent/scripts/instant-capture.sh` with the qcc-built `instant-demo`:

```
INSTANT_OUT=/dev/shmem ./instant-capture.sh baseline   4 ./instant-demo -d 3
INSTANT_OUT=/dev/shmem ./instant-capture.sh regression 4 ./instant-demo -d 3 -L 55 -n 2 -b 700 -w 90
```

| Run | Demo output | `.kev` | `.txt` | Probe events | sha256 of `.kev` |
|---|---|---|---|---|---|
| baseline | cycles=2948 overruns(>400us)=207 worst=79666 us | 3,400,929 B | 11,851,181 B | 5,455 | `5373bbf158437fb7e7d5858f02ac8cdd9217e4ea4783dfe670ccae2212fe9e74` |
| regression | cycles=3100 overruns(>400us)=457 worst=106145 us | 3,925,045 B | 13,733,691 B | 6,698 | `fe884f9f5de77f391580fe1a364cb216f8a0be912baa4406e001639f35a1a3ce` |

The trace header is QNX's own (`TRACEPRINTER version 1.02`, `TRACE_SYSNAME:: QNX`, `TRACE_SYS_RELEASE:: 8.0.0`, `TRACE_CYCLES_PER_SEC:: 2497603971`, `TRACE_CPU_NUM:: 2`).

A contiguous 1 MB excerpt of the regression trace is committed as [`examples/traces/qnx80-vbox-excerpt.txt`](../../examples/traces/qnx80-vbox-excerpt.txt) and used by the test suite.

## What the real traces changed in Critical Instant

The engine was first written from the documentation and synthetic traces. The real traces exposed three differences, now fixed and covered by a test:

1. **Thread names** arrive as `PROCESS:PROCTHREAD_NAME` with `pid`, `tid`, `name`. They were being taken as process names.
2. **Probe strings** are printed as `STR:"INST|B|control_cycle", d0:0x…`. The quote and comma ended up in the span name.
3. **Interrupts** on QNX 8.0 are single `INTERRUPT:INT_DELIVER intr_id:…` events, not `INT_ENTR`/`INT_EXIT` pairs.

They also led to a new rule, `trace-gaps`. In the baseline, **118 stretches of at least 5 ms had no event on any CPU, adding up to 2.26 s of 4.06 s**. A running QNX system always produces clock and scheduling events, so in those stretches the VM was not executing: the hypervisor had descheduled it. Critical Instant now reports this, and lowers its confidence in any timing finding that overlaps a gap, instead of blaming a thread for time the trace never saw.

## Results on the real traces

- `instant compare baseline.txt regression.txt` → **FAIL, exit code 1**, 19 regressions. Examples:
  - `control_cycle` budget violation rate 7.0 % → 14.1 %;
  - `instant-demo/sensor` ready latency p99 180.7 µs → 2.80 ms.
- Regression run: of 416 `control_cycle` budget misses, **9 overlap silent gaps** (their cause is not observable). The other 407 happened in observed time.
  - The worst instance (106.14 ms) is mostly inside a silent gap, so Critical Instant explains the worst *observed* miss instead: 4.94 ms, during which `control` was RUNNING 4.53 ms, READY 315 µs and REPLY-blocked 96 µs. The prio-55 `load2` ran on the other CPU in that window.
  - Because the trace has silent gaps, that RUNNING time may also include hypervisor stalls shorter than the 5 ms gap threshold; the finding says so.

Both full captures ship with the repo as `examples/traces/qnx80-vbox-{baseline,regression}.txt.gz` (provenance `live`). The web app loads them at start, labels them "QNX capture", and draws the silent gaps as a hatched "unobserved" band on the timeline and the budget line.

## Limits

- Absolute timings in these traces include hypervisor effects. They show that the capture → analysis pipeline works on real QNX output. They do **not** measure QNX's real-time performance; that needs real hardware (e.g. Raspberry Pi 4/5) or a VM with dedicated cores.
