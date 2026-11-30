# Technical decisions

Format: **Ruling:** decision — why — cost if wrong.

1. **Ruling:** Input is `traceprinter` text, not binary `.kev`. — The binary header/record layout is not documented in what we could verify; traceprinter is the documented, supported converter and runs on Windows/Linux too. — If text output differs on real captures, parser fixes are needed (mitigated by tolerant parsing + diagnostics).
2. **Ruling:** TypeScript on Node ≥ 22.18 with native type stripping, no bundler for Node code. — Zero build step for judges; one language across engine, CLI, API, MCP, web. — Syntax limited to erasable TS (no enums/namespaces).
3. **Ruling:** Filesystem store under `.data/` instead of PostgreSQL. — Local single-user analysis; no setup for evaluators. — Multi-user/team history would need a database later.
4. **Ruling:** Span markers via `TraceEvent(_NTO_TRACE_INSERTUSRSTREVENT)` with an `INST|kind|name` string protocol. — Documented, needs no ability, appears in the same timeline as kernel events. — String events cost more than integer events; acceptable at 1 kHz.
5. **Ruling:** Synthetic demo traces from a deterministic scheduler simulator, labelled `provenance: synthetic` in-file and on every surface. — Lets the product be developed and demonstrated without hardware, and gives a stable test fixture. — Simulator behaviour is simpler than procnto; findings on it prove the engine, not QNX behaviour.
6. **Ruling:** Hand-written MCP JSON-RPC over stdio (no SDK dependency). — The protocol subset needed (initialize, tools/list, tools/call) is small; avoids a dependency and supply-chain risk. — Must track protocol changes manually.
7. **Ruling:** Canvas timeline, custom SVG charts; no chart library. — Tens of thousands of segments need canvas; keeps JS at 62 kB gzip. — More custom code to maintain.
8. **Ruling:** Scheduling-latency severity scales with priority rank. — Low-priority background work waiting is expected; flagging it as critical is noise. — A genuinely important low-priority thread is under-reported unless it carries probe spans.
9. **Ruling:** Threads matched across traces by process basename + tid. — PIDs change between boots. — Two instances of the same binary collide; acceptable for the target use case.
