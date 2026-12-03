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

## The fix run (recorded 2026-12-03)

The fix addresses the two causes the analysis found: the load threads drop to priority 45, below control's 50, with the same work, and the sensor's work returns to the baseline's 35 µs. Same VM, same image, and the same `instant-demo` binary as the first two runs (`/data/opt/instant/instant-demo`, 18,944 B). The VM's clock had drifted; it reads 2026-12-02 in the trace headers.

```
INSTANT_OUT=/dev/shmem ./instant-capture.sh fixed     4 ./instant-demo -d 3 -L 45 -n 2 -b 700 -w 35
INSTANT_OUT=/dev/shmem ./instant-capture.sh baseline2 4 ./instant-demo -d 3
```

`baseline2` is an unchanged baseline, recorded minutes after the fix run. We recorded it after the fix run's compare had failed, to check how much two runs of the same code differ on this VM. Each command ran once, and every run is reported here.

| Run | Demo output | `.kev` | `.txt` | Probe events | sha256 of `.kev` |
|---|---|---|---|---|---|
| fix | cycles=3005 overruns(>400us)=325 worst=305548 us | 3,021,067 B | 11,079,788 B | 5,938 | `177ed8ea28fc6a1ea2da61a934e7b37e21a0b3bf86f2f28aaa0bc792bd10a29b` |
| baseline re-run | cycles=3001 overruns(>400us)=268 worst=152587 us | 3,501,251 B | 12,626,507 B | 5,797 | `b01673746ee621c2a38d5d0f09b936c64726ac7d19aa57ee19e547e025a710f8` |

One earlier fix run is not used: it ran a later build of `instant-demo` (`/tmp/instant-demo`, 19,064 B, built for the `instant-rm` test), not the binary of the first two runs. Its output was cycles=3007 overruns(>400us)=309 worst=121324 us; `.kev` sha256 `2b97fdf6c07930fe8b3de402e078b6c5c4137b312d5f2a677bab51717f813e55`.

### The regression gate: FAIL on every pair

| `instant compare` | Result |
|---|---|
| baseline → regression | FAIL, 20 regressions |
| regression → fix | FAIL, 44 regressions |
| baseline → fix | FAIL, 40 regressions |
| baseline → baseline re-run (same code) | **FAIL, 25 regressions** |
| baseline re-run → fix | FAIL, 35 regressions |

The unchanged baseline fails against itself from another day. On this VM, run-to-run noise is larger than the gate's default 20 % tolerance, so the gate cannot tell a fix from noise here. We did not raise the tolerance. The fix run was also the noisiest of the four: 60 % of it has no events on any CPU, and QNX's own threads show it (`devb-eide/async_io` starved 425 ms, `tracelogger` waited up to 851 ms for a CPU).

### What changed in the observed time

Counting only `control_cycle` misses with no unobserved time inside (the same rule the critical instant and `missContention` use):

| | baseline | regression | baseline re-run | fix |
|---|---|---|---|---|
| unobserved share of the trace | 56 % | 38 % | 54 % | 60 % |
| runs / misses (rate) | 2,726 / 192 (7.0 %) | 2,950 / 416 (14.1 %) | 2,898 / 254 (8.8 %) | 2,570 / 266 (10.4 %) |
| fully observed misses | 172 | 407 | 235 | 235 |
| application threads at or above control's priority that ran while control waited | sensor | sensor, load1, load2 | sensor | sensor |
| control READY time in those misses | 46.6 ms | 81.9 ms | 37.6 ms | 29.8 ms |
| sensor ready latency p99 | 180.7 µs | 2.80 ms | 533.8 µs | 258.2 µs |
| critical instant (contention rule) | 2 contenders: devb-eide, sensor | 3: load1, load2, sensor | 1: sensor | 1: sensor |

The injected cause is gone: the load threads no longer run ahead of control. The test `on the real fix capture, the load threads no longer compete with control` pins this. Whether the fix brings the miss rate back to the baseline cannot be shown on this VM: the fix (10.4 %) sits between the two baselines (7.0 % and 8.8 %) and the regression (14.1 %), and two baselines differ by 1.8 points.

Both traces ship as `examples/traces/qnx80-vbox-{fix,baseline-rerun}.txt.gz` and are in the web app's library.

## Limits

- Absolute timings in these traces include hypervisor effects. They show that the capture → analysis pipeline works on real QNX output. They do **not** measure QNX's real-time performance; that needs real hardware (e.g. Raspberry Pi 4/5) or a VM with dedicated cores.
