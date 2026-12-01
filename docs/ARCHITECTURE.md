# Architecture

```
runtime/qnx-agent (C, on target)        packages/trace-engine (TypeScript, host)
  instant_probe.h  ─ INST|B/E/BUDGET ─┐    parse.ts     traceprinter text → RawEvent[]
  instant-demo     ─ MsgSend/Receive ─┤    model.ts     → per-thread state intervals, per-CPU run slices,
  instant-capture.sh (tracelogger,    │                   probe spans, interrupts, kernel calls
                       traceprinter)   │    analyze.ts   → metrics + evidence-carrying findings (8 rules)
                                       │    compare.ts   → baseline vs candidate deltas, pass/fail
               run.txt ───────────────►┘    report.ts    → Markdown evidence report
                                            timeline.ts  → windowed, downsampled render data
                                            synth.ts     → deterministic scheduler simulator (synthetic data)
                                                 │
            ┌──────────────────┬─────────────────┼──────────────────┐
            ▼                  ▼                 ▼                  ▼
     packages/cli        apps/api (http)   packages/mcp (stdio)   skills/critical-instant
     analyze/compare     /api/traces…      read-only tools        Claude Code workflow
                              │
                              ▼
                         apps/web (React + Vite, canvas timeline)
```

## Key design points

- **One engine, many surfaces.** CLI, API, MCP and web all call the same functions; nothing is re-implemented in the UI.
- **Deterministic first.** Every finding is computed from events with explicit thresholds, carries evidence windows (ns from trace start) and a confidence with its rationale. No LLM is needed for any finding.
- **Provenance is data.** `synthetic | imported | live` travels from the file header through every API response into every screen and report.
- **No build step for Node code.** TypeScript runs directly on Node ≥ 22.18 (type stripping), so `node packages/cli/src/main.ts` works from a clean checkout.
- **Local by default.** The API binds to 127.0.0.1, stores traces under `.data/`, and optionally requires a bearer token (`INSTANT_API_TOKEN`).

## Analysis rules

| Rule | Signal | Severity logic |
|---|---|---|
| `timing-budget` | probe span duration > declared budget | critical if > 2 % of runs or worst > 2× budget |
| `scheduling-latency` | READY→RUNNING p99 / max | info for below-median-priority threads without spans; critical at ≥ 2.5× threshold |
| `priority-anomaly` | lower-priority thread ran while a higher one was READY | warning, 60 % confidence (runmask not visible in trace) |
| `starvation` | continuous READY ≥ 5 ms | warning |
| `ipc-blocking` | SEND+REPLY-blocked ≥ 25 % of active time | info; server paired exactly from COMM events (rcvid), else inferred from co-running threads at lower confidence |
| `cpu-saturation` | a 10 ms window ≥ 95 % busy | info/warning |
| `release-jitter` | start-to-start deviation of periodic spans | info |
| `interrupt-latency` | INT_ENTR→INT_EXIT ≥ 50 µs | info/warning |

Root-cause attribution for budget misses: inside the worst instance, time is split into READY (CPU contention), SEND/REPLY (IPC) and RUNNING (the work itself); co-runners are listed from per-CPU run slices via binary search (`whoRan`).
