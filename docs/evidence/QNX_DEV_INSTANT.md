# Evidence: the `/dev/instant` resource manager on QNX 8.0

Recorded 2026-12-01 on the same QNX 8.0 x86_64 VirtualBox target as [QNX_CAPTURE.md](QNX_CAPTURE.md), with binaries built by `qcc` from SDP 8.0 ([build](QNX_BUILD.md)).

## What it is

`instant-rm` ([`runtime/qnx-agent/src/instant_rm.c`](../../runtime/qnx-agent/src/instant_rm.c)) is a QNX resource manager built on the `iofunc`/`dispatch` layer. It registers the pathname `/dev/instant` with `resmgr_attach()`.

- **Programs report to it** through [`instant_live.h`](../../runtime/qnx-agent/include/instant_live.h). They `open()` the path and `write()` one line per finished span. On QNX each `write()` is a message to the resource manager.
- **People read it** with ordinary tools: `cat /dev/instant` prints the live budget table, built by `io_read`.
- **The host reads it too:** `instant live` parses the same text, and `--fail-on-miss` turns it into a gate.

It needs no trace session, so it can stay running on a target. The kernel trace (tracelogger) is still what explains a miss.

## Run on the target

Current output layout (2026-12-01 rebuild, fits an 80-column console). This run is the one recorded in the demo video, typed on the VM console:

```
# ./instant-rm &
instant-rm: serving /dev/instant (pid 2785303)
# pidin -p instant-rm
     pid tid name                         prio STATE          Blocked
 2785303   1 ./instant-rm                  10r RECEIVE        1
# ./instant-demo -d 3 -r -L 55 -n 2 -b 700 -i 15000 -w 90
instant-demo: period=1000us sensor_work=90us load=2 x prio 55 (burst 700us / 15000us) for 3s
control: cycles=3000 overruns(>400us)=286 worst=4155 us
# cat /dev/instant
# /dev/instant: instant-rm pid 2785303, up 22.4 s; all times in us
# p99 over the last 1024 samples of each span
# span         budget   count misses  miss%     last      p99       max     pid
 control_cycle    400    3000    286   9.53    377.4    587.7    4155.5 2797592
# rejected_lines 0
```

The demo's own counters (3000, 286, 4155 µs) agree with `/dev/instant` (3000, 286, 4155.5 µs). A second 80-column run is committed as [`examples/live/qnx80-vbox-80col.txt`](../../examples/live/qnx80-vbox-80col.txt).

The runs below were made with the first build, whose header was one wide line. `instant live` reads both layouts, and both are pinned by `packages/trace-engine/test/live.test.ts`.

```
$ ./instant-rm &
instant-rm: serving /dev/instant (pid 1785881)
$ ls -l /dev/instant
crw-rw-rw-  1 root root 0,   1 2026-11-30 12:11 /dev/instant
$ ./instant-demo -d 3 -r
instant-demo: period=1000us sensor_work=35us load=0 x prio 0 (burst 700us / 15000us) for 3s
control: cycles=2999 overruns(>400us)=77 worst=4150 us
$ cat /dev/instant
# Critical Instant live budgets: /dev/instant (instant-rm pid 1785881, up 4.0 s, p99 over the last 1024 samples)
# span                   budget_us     count   misses   miss%    last_us     p99_us     max_us      pid
  control_cycle                400      2999       77    2.57      283.6      429.1     4150.7  1814554
# rejected_lines 0
```

The demo counts its own cycles independently, and the two agree. Its counts are 2999 cycles, 77 overruns and a worst case of 4150 µs; `/dev/instant` shows 2999, 77 and 4150.7 µs.

Then a reset, the regression workload, and one malformed write:

```
$ pidin -p instant-rm
     pid tid name                         prio STATE          Blocked
 1785881   1 ./instant-rm                  10r RECEIVE        1
$ echo R > /dev/instant
$ ./instant-demo -d 3 -r -L 55 -n 2 -b 700 -i 15000 -w 90
instant-demo: period=1000us sensor_work=90us load=2 x prio 55 (burst 700us / 15000us) for 3s
control: cycles=3001 overruns(>400us)=291 worst=3584 us
$ echo "not a sample" > /dev/instant
$ cat /dev/instant
# Critical Instant live budgets: /dev/instant (instant-rm pid 1785881, up 3.0 s, p99 over the last 1024 samples)
# span                   budget_us     count   misses   miss%    last_us     p99_us     max_us      pid
  control_cycle                400      3001      291    9.70      374.1      904.1     3584.2  1916956
# rejected_lines 1
```

These outputs are committed as [`examples/live/`](../../examples/live) and pinned by `packages/trace-engine/test/live.test.ts`.

From the host, over SSH:

```
$ ssh target cat /dev/instant | instant live - --fail-on-miss ; echo exit=$?
Critical Instant live · /dev/instant on the target (instant-rm pid 1785881, up 138.6 s)
■ control_cycle  42 of 1001 over 400 µs (4.20 %)  last 297.4 µs · p99 509.7 µs (last 1024) · max 997.9 µs  pid 2084894
exit=1
```

## Priority inheritance, seen in the kernel trace

`instant-rm` runs at priority 10 (`pidin` above). A kernel trace was captured while the demo reported to it:

```
INSTANT_OUT=/dev/shmem ./instant-capture.sh live 3 ./instant-demo -d 1 -r
```

The trace was converted with the SDP's host `traceprinter`; the VM image does not include it. It is committed as `examples/traces/qnx80-vbox-live-rm.txt.gz`. The `.kev` sha256 is `c17ab026bf3d703e58f17fc3f53540c927e49e910665fdcc164d85782f525ebf`.

In that trace, these are the priorities of `instant-rm`'s thread events (pid 1785881):

| Event | priority:10 | priority:50 |
|---|---|---|
| `THRUNNING` | 0 | 1064 |
| `THRECEIVE` | 1 (startup) | 1004 |

Every time the resource manager ran, it ran at 50, the control loop's priority. It did not run at its own priority of 10. QNX gives a server thread the priority of the client whose message it receives. As a result, a lower-priority thread cannot delay the report, and the report never runs above the control loop.

## Cost, measured on this VM

The report is a synchronous message, so the resource manager's work counts against the control loop's period. It does not count against the measured span: `instant-demo` writes the sample after `INSTANT_END`. RUNNING time per message, from the same trace:

| Thread | Work per message | RUNNING per message, p10 / p50 / p90 |
|---|---|---|
| `instant-rm` | parse one line, update counters | 12.8 / 69.3 / 119.5 µs |
| `instant-demo/sensor` (for comparison) | 35 µs of busy work | 80.8 / 89.7 / 114.1 µs |

The sensor server's own work is a fixed 35 µs, so roughly 50 µs of each message on this VM is virtualisation and trace-logging overhead. `instant-rm` shows the same order of cost. These numbers come from a VM on Hyper-V with an instrumented kernel logging wide events. They are not a measurement of `instant-rm` on real hardware.

## Limits

- At most 32 span names. The p99 is computed over the last 1024 samples of each span. Lines longer than 1 KB per write are truncated and counted as rejected.
- The server is single-threaded. Each `read()` from offset 0 takes a fresh snapshot. A reader that reads in small pieces while another reader starts over can see the table change between pieces. `cat` reads the whole table in one call.
- Attaching `/dev/instant` needs root, or the `PROCMGR_AID_PATHSPACE` ability. Use `-p` to choose another path.
