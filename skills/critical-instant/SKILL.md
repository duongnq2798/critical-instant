---
name: instant
description: Analyze QNX 8.0 kernel traces (traceprinter text) with Critical Instant — explain timing-budget misses, scheduling latency, message-passing waits and interrupts, and run timing regression checks. Use when the user has a QNX trace, asks why a real-time thread missed a deadline, or wants a timing gate in CI.
---

# Critical Instant

Deterministic analysis of QNX kernel traces. Every conclusion must come from tool output; never invent telemetry, timestamps, thread ids or priorities.

## Inputs

- `traceprinter` **text** output (`traceprinter -f run.kev -o run.txt`). Binary `.kev` files must be converted first.
- Traces whose header says `provenance: synthetic` are **simulations**. Always say so when you report on them.

## Tools (pick the first that is available)

1. **MCP** (`instant` server): `analyze_trace`, `get_finding`, `who_ran`, `thread_states`, `compare_traces`, `trace_report`. All read-only.
2. **CLI** from the repo root:
   - `node packages/cli/src/main.ts analyze <trace.txt> [--json]`
   - `node packages/cli/src/main.ts compare <baseline> <candidate> [--json]` (exit 1 = regression)
   - `node packages/cli/src/main.ts report <trace.txt> -o report.md`
   - Options: `--budget span=us`, `--latency-us N`, `--cycles-per-sec HZ`.

## Investigation workflow

1. `analyze_trace` → note provenance, health score, spans and the finding list.
2. For each critical/warning finding: `get_finding` → read its evidence windows (ns from trace start).
3. For a budget miss or latency spike, call `who_ran` on the evidence window to confirm which threads held the CPUs, and `thread_states` on the affected thread to see READY vs SEND/REPLY vs RUNNING.
4. Classify the cause:
   - mostly **READY** → CPU contention: priority assignment, runmask/affinity, adaptive partitioning;
   - mostly **SEND/REPLY** → server path: inspect the server's handler, consider priority inheritance on the channel, separate channels;
   - mostly **RUNNING** → the work itself got longer: profile the code between the probes;
   - **interrupt** findings → move work from ISR to an IST.
5. Report: finding id, severity, the numbers, the window, the threads (pid:tid and name), confidence, and next steps. Quote tool numbers exactly.

## QNX engineering constraints to respect

- QNX scheduling is priority-preemptive per CPU; a READY higher-priority thread preempts lower ones. READY time for low-priority background threads is usually expected.
- QNX mutexes use priority inheritance by default; message passing propagates client priority to the server unless disabled on the channel.
- `tracelogger` needs root and only one instance at a time; user events via `TraceEvent(_NTO_TRACE_INSERTUSRSTREVENT)` need no ability.
- Do not recommend changes you cannot tie to evidence in the trace.
