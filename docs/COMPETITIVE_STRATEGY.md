# Competitive strategy

## Positioning

**Category:** Developer Tooling & Host Tools (eligible for the Grand Prize, and for one bonus prize).
**Bonus target:** Best Codelab/Tutorial — a tutorial on instrumenting and diagnosing a real-time deadline miss on QNX 8.0 is useful on its own, and it reuses the probe header. *Best use of QNX-specific Technologies* is the alternative if we add a resource manager (see below); only one bonus can be won.

**One-line pitch:** Critical Instant connects a deadline miss to its cause in a QNX kernel trace, and fails CI when a change makes timing worse.

## Why this can win, criterion by criterion

| Criterion | Our evidence | Gap to close |
|---|---|---|
| Technological implementation | Real traceprinter parser tested against the docs' example; thread-state reconstruction; 8 deterministic rules; regression diff; 13 automated tests; C probe header + demo using MsgSend/MsgReceive/MsgReply and TraceEvent | **Must** compile with qcc and capture a real trace on QEMU or a Raspberry Pi. Without this the project is exposed at Stage 1 and on criterion 1. |
| Design | Full workspace: home, diagnostics, budget line, timeline explorer, threads, regression gate, library, capture guide; honest provenance everywhere; loading/empty/error states | Screenshot review at 390/768/1440; light theme optional |
| Potential impact | Automotive/robotics/medical control loops; CI timing gates are a real gap; works with stock QNX tools | Short, concrete story in the video: "a priority change in a camera pipeline breaks a motor-control loop" |
| Innovation & AI | Evidence-grounded findings; read-only MCP server so an AI assistant can investigate traces without inventing telemetry; Claude Code skill | Optional: LLM narrative over the evidence, strictly citing finding ids |

## Differentiators

1. **Symptom → cause in one click** (budget line → exact window → who ran).
2. **Timing regression gate for CI** (`instant compare`, exit code).
3. **Same engine everywhere:** CLI, HTTP API, web, MCP.
4. **No agent daemon needed on the target:** stock `tracelogger` plus a header-only probe.

## Deliberately not built (and why)

- PostgreSQL/Redis: a filesystem store is enough for local analysis; adds setup cost for judges.
- Live streaming dashboard: tracelogger captures are file-based; faking "live" would violate honesty rules.
- Python/TypeScript SDK packages beyond the HTTP API typings: low judging value versus making the QNX integration real.

## Next highest-value actions

1. Build `runtime/qnx-agent` with qcc, run on QEMU x86_64, capture baseline + regression, commit the real `.txt` traces as fixtures, add parser tests on them. **(needs the user's QNX SDP install)**
2. Record the < 3 min video on the real capture.
3. Write the codelab ([docs/guides/CAPTURE.md](guides/CAPTURE.md) is the seed).
4. Optional bonus-track feature: a `/dev/instant` resource manager that exposes live span stats from the target.
