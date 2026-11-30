# QNX integration

Everything here was checked against QNX SDP 8.0 documentation on 2026-11-30 unless marked **unverified**.

## Data path

```
QNX 8.0 target                                   host (Windows / macOS / Linux)
──────────────                                   ─────────────────────────────
app with probes ──TraceEvent(user str)──┐
procnto (instrumented) ─kernel events──────┤
                                            ▼
                          tracelogger -w -f run.kev
                                            │
                          traceprinter -f run.kev -o run.txt  (target or host)
                                            │ copy
                                            ▼
                          instant analyze / compare / serve / MCP

Live path (no trace session):

app ──write("S span budget ns")──► instant-rm (resource manager, /dev/instant)
                                            │ cat /dev/instant
                                            ▼
                          ssh target cat /dev/instant | instant live -
```

## APIs and tools used

| Facility | How Critical Instant uses it | Source |
|---|---|---|
| `TraceEvent()` — `<sys/neutrino.h>`, `<sys/trace.h>`, `int TraceEvent(int cmd, ...)` | `_NTO_TRACE_INSERTUSRSTREVENT` with an event id in `[_NTO_TRACE_USERFIRST, _NTO_TRACE_USERLAST]` emits span markers. Inserting user events needs no ability; buffer/control commands need `PROCMGR_AID_TRACE`. | [traceevent.html](https://www.qnx.com/developers/docs/8.0/com.qnx.doc.neutrino.lib_ref/topic/t/traceevent.html) |
| `tracelogger` | Capture: `-s seconds`, `-w` wide events, `-f file` (default `/dev/shmem/tracebuffer.kev`), `-n` buffers, `-c` continuous, `-F` class filter. Must run as root; only one at a time. | [tracelogger.html](https://www.qnx.com/developers/docs/8.0/com.qnx.doc.neutrino.utilities/topic/t/tracelogger.html) |
| `traceprinter` | Conversion: default `-p "t:0x%08c CPU:%02C %-16Z:%-18z"`; runs on QNX, Linux and Windows. | [traceprinter.html](https://www.qnx.com/developers/docs/8.0/com.qnx.doc.neutrino.utilities/topic/t/traceprinter.html) |
| `libtraceparser` | Not used yet. Documented call order `traceparser_init → traceparser_cs → traceparser → traceparser_destroy`; candidate for an on-target summariser. | [traceparser.html](https://www.qnx.com/developers/docs/8.0/com.qnx.doc.neutrino.lib_ref/topic/t/traceparser.html) |
| `ChannelCreate`, `ConnectAttach`, `MsgSend`, `MsgReceive`, `MsgReply` | `instant-demo`'s control loop ↔ sensor server; produces SEND/REPLY/RECEIVE-blocked states in the trace. | QNX Neutrino library reference |
| Resource manager framework: `dispatch_create`, `resmgr_attach`, `iofunc_func_init`, `iofunc_attr_init`, `iofunc_read_verify`, `iofunc_write_verify`, `resmgr_msgread`, `dispatch_block`, `dispatch_handler` | `instant-rm` registers `/dev/instant`; `io_write` takes span samples, `io_read` serves the live budget table. `<sys/iofunc.h>` must come before `<sys/dispatch.h>` so `RESMGR_OCB_T` is `iofunc_ocb_t`. Attaching a path needs root or `PROCMGR_AID_PATHSPACE`. Measured on the target: [QNX_DEV_INSTANT.md](evidence/QNX_DEV_INSTANT.md). | QNX Neutrino resource manager guide and library reference |
| `clock_nanosleep(TIMER_ABSTIME)`, `pthread_attr_setschedparam` (SCHED_FIFO) | Periodic release and explicit priorities for the demo. | POSIX / QNX library reference |

## Trace format handled by the parser

- Event lines: `t:0x<cycles> CPU:<nn> <CLASS padded>:<EVENT padded> key:value …` (the docs' default format).
- Continuation lines (indented `key:value`) attach to the previous event — e.g. `PROCCREATE_NAME` → `ppid`, `pid`, `name`.
- Header block keys `NAME:: value` before the first event; `TRACE_CYCLES_PER_SEC` and `TRACE_CPU_NUM` are used.
- 32-bit cycle wrap is detected and unwrapped; events are stably sorted by time.
- Classes used: `THREAD` (`TH<STATE>`), `PROCESS`, `INT_ENTR`/`INT_EXIT`, `KER_CALL`/`KER_EXIT`, user events (`USREVENT`/`USER*`).
- Thread states as named by traceprinter: THDEAD, THRUNNING, THREADY, THSTOPPED, THSEND, THRECEIVE, THREPLY, THWAITPAGE, THSIGSUSPEND, THSIGWAITINFO, THNANOSLEEP, THMUTEX, THCONDVAR, THJOIN, THINTR, THSEM, THNET_SEND, THNET_REPLY, THCREATE, THDESTROY.

The test `parses the documented traceprinter example` uses the docs' own sample lines.

## Unverified (must be confirmed on a real capture)

- Exact text of wide-mode THREAD parameters (whether priority/policy appear and under which key). The parser accepts `prio:` or `priority:`; priority-based rules degrade gracefully without it and say so in an assumption.
- Exact traceprinter rendering of `_NTO_TRACE_INSERTUSRSTREVENT` events. The parser searches the whole event text for the `INST|…` marker, so it does not depend on the column layout.
- Interrupt parameter key name (`interrupt`, `vector` or `irq` are all accepted).
- Thread names: whether `pthread_setname_np` names appear in the trace (THNAME / PROCTHREAD_NAME).

## Compatibility matrix

| Component | Platform | Status |
|---|---|---|
| Trace engine, CLI, API, MCP, web | Windows 10 (Node 24) | ✅ tested |
| Trace engine, CLI, API, MCP, web | Linux / macOS (Node ≥ 22.18) | expected; CI runs on Ubuntu |
| `instant_probe.h`, `instant-demo` | QNX SDP 8.0, x86_64 (QEMU) / aarch64le (RPi 4/5) | ⚠️ not yet compiled |
| `instant-capture.sh` | QNX 8.0 target shell | ⚠️ not yet run |
