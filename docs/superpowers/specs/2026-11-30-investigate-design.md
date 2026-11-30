# Design: `instant investigate`, an AI investigator whose every claim is checked against the trace

Status: approved in chat 2026-11-30 (SDK install, own API key, Messages API + Tool Runner, budget ≤ $15). This file is the written spec for review.

## Problem

Critical Instant's rules say *what* is wrong (a budget miss, READY latency, a regression). Going from there to *why* still means an engineer clicking through windows, threads and CPUs. An LLM can do that walk, but an LLM report about timing is only useful if nothing in it is invented. The innovation here is the second half: the model may only state facts that the deterministic engine re-computes and confirms.

## Goals

- Given one trace, or a baseline and a candidate, an agent investigates over several tool calls and returns a cause report.
- Every factual claim in the report carries a machine-checkable assertion. A deterministic verifier recomputes it from the trace and marks it `verified`, `contradicted` or `unverifiable`. Sentences without an assertion are shown as interpretation, never as fact.
- Works from the CLI, the HTTP API, the web workspace and MCP, with one shared tool layer.
- Judges without an API key can replay a recorded real run, labelled as recorded (model, date, tokens).
- A measured accuracy number from simulator scenarios whose cause is known.

## Non-goals

- No chat UI. One question in, one report out.
- No write access of any kind: tools are read-only over the parsed trace.
- No claim that the agent is always right. The eval number is reported as measured.

## Architecture

```
trace file ─▶ trace-engine (parse, model, analyze)  ◀── unchanged
                    │
                    ▼
        query.ts   read-only queries (shared by MCP + agent)
        verify.ts  assertion checker (pure, unit-tested)
                    │
packages/investigate ── agent loop (Anthropic SDK, Tool Runner)
                    │     tools = query.ts functions
                    │     final tool = submit_report (strict schema)
                    │     verify → one correction round → final report
                    ▼
        InvestigationRun JSON (steps, claims + verdicts, usage, model, date)
           ├─ CLI: instant investigate a.txt [--baseline b.txt] [-o run.json]
           ├─ API: POST /api/traces/:id/investigate (disabled when read-only), GET recorded runs
           ├─ Web: Investigate view (live or recorded run)
           └─ MCP: query tools + verify_claims tool
```

### `trace-engine/src/query.ts`

Pure functions over `(model, analysis)`, each returning compact JSON with ns timestamps relative to trace start:

| Tool | Returns |
|---|---|
| `overview` | provenance, duration, CPUs, silent-gap total, spans with budgets, finding list (id, rule, severity, title) |
| `finding(id)` | evidence windows, subjects, metrics, confidence |
| `span_instances(name, order, limit)` | instances sorted worst/first, each with whether it overlaps unobserved time |
| `window_stats(from, to)` | per-thread RUNNING / READY / SEND+REPLY / other ns, per-CPU occupancy and top threads, unobserved ns (moved from the web `useCursorStats` so web and agent compute identically) |
| `thread_states(thread, from, to)` | state intervals, capped |
| `thread_metrics(thread)` | CPU %, READY latency stats, blocked time by state |
| `compare()` | the existing comparison, when a baseline is given |

Existing MCP tools are re-expressed on top of these, so there is one implementation.

### `trace-engine/src/verify.ts`

Assertion types (a closed set; each has a recompute function and a tolerance rule):

| Type | Checks |
|---|---|
| `state_time` | ns a thread spent in a state within [from, to] |
| `cpu_share` | ns a thread ran on a CPU within [from, to] |
| `span_duration` | duration of the span instance starting at t |
| `span_count` | count / violations of a span (whole trace) |
| `ready_latency` | a percentile of a thread's READY latency |
| `unobserved` | unobserved ns within [from, to] |
| `metric_delta` | baseline vs candidate value of a compared metric |
| `ran_before` / `preempted_by` | thread X was RUNNING on the CPU while thread Y was READY in the window |

Tolerance: within max(5 %, 2 µs) for durations; exact for counts; percentiles within 5 %. Verdicts: `verified`, `contradicted` (with the recomputed value), `unverifiable` (unknown thread, window outside the trace, malformed).

### `packages/investigate`

- Model `claude-opus-5-5`, adaptive thinking, effort `high`, streaming, `fallbacks: "default"` (server-side fallback beta) with a note to the user.
- Tool Runner with the query tools plus `submit_report({summary, cause, claims[], interpretation[], next_steps[]})`; `claims[].assertion` uses `strict: true` schemas.
- After `submit_report`: run the verifier. If any claim is `contradicted`, send the verdicts back once and let the model resubmit. The final report keeps the verdict of every claim; contradicted claims that survive are shown struck through, not hidden.
- Limits: max 20 tool calls, task budget, `max_tokens` per the skill defaults. Usage and cost recorded in the run file.
- System prompt states the trace semantics (states, unobserved gaps, provenance) and that only asserted claims count as facts.

### Recorded runs

`examples/investigations/*.json`: real runs on the two QNX captures and selected scenarios, each with model id, date, token usage and the verifier verdicts. The API serves them read-only; the demo VPS shows them without a key, labelled "Recorded run, <model>, <date>".

### Web

An Investigate view per trace:
- each tool call as a step ("looked at window A–B on CPU 1"), clickable into the timeline with A/B cursors set;
- the report with a verdict glyph per claim, the recomputed value on contradicted ones, and interpretation set apart.

Live mode streams steps when the API is writable and a key is configured on the server.

## Evaluation

Simulator scenarios have a known injected cause (priority preemption, IPC server slowdown, interrupt storm, CPU saturation, no regression). For N scenarios (target 10, cost-capped), record:
- whether the report's `cause` names the injected cause and thread (graded by a deterministic check against the scenario spec, not by an LLM);
- claim counts by verdict.

Results go to `docs/evidence/INVESTIGATE_EVAL.md` with the exact numbers, including failures. Total spend for development and eval ≤ $15; every paid run is logged.

## Testing

- `verify.test.ts`: each assertion type verified / contradicted / unverifiable on the committed QNX excerpt and a synthetic trace.
- `query.test.ts`: `window_stats` matches the A/B readout numbers already checked in the browser (control RUNNING 4.53 ms, READY ≈ 314 µs, REPLY ≈ 97 µs around the worst observed miss).
- Agent loop tested with a scripted fake client (no network) for: correction round, tool-call cap, malformed submit.

## Risks

- **Model cites a window wrongly:** the verifier catches it, and that is the point.
- **Cost overrun:** hard caps on tool calls and tokens, plus usage logging.
- **Judges cannot run it without a key:** recorded runs and the eval doc.
- **SDK install under pnpm minimumReleaseAge:** pin a version that is old enough; never relax the policy.
