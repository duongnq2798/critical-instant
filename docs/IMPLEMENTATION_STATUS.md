# Implementation status

_Last updated: 2026-11-30_

Definition of done: works · tested · handles errors · documented · integrated · demonstrable.

| Feature | Works | Tested | Errors handled | Documented | Notes |
|---|---|---|---|---|---|
| traceprinter parser | ✅ | ✅ doc example, wrap, malformed, empty | ✅ diagnostics | ✅ | real-capture fixtures still missing |
| Thread-state model, spans, IRQ, kernel calls | ✅ | ✅ | ✅ | ✅ | |
| 8 analysis rules + root-cause attribution | ✅ | ✅ (scenario tests) | ✅ | ✅ | thresholds configurable via CLI flags |
| Regression comparison | ✅ | ✅ | ✅ | ✅ | |
| Markdown report | ✅ | ✅ | — | ✅ | |
| Scheduler simulator (synthetic data) | ✅ | ✅ deterministic | — | ✅ | always labelled synthetic |
| CLI | ✅ | manual | ✅ validation, binary .kev detection | ✅ | |
| HTTP API | ✅ | ✅ 3 tests incl. auth, upload validation | ✅ consistent error JSON | ✅ | no OpenAPI file yet |
| MCP server | ✅ | ✅ handshake, tools, sandbox | ✅ | ✅ | |
| Web workspace | ✅ | manual (browser) | ✅ loading/empty/error | ✅ | no e2e tests yet |
| Public read-only demo mode (403 on writes, rate limit, CSP) | ✅ | ✅ | ✅ | ✅ docs/guides/DEPLOY.md | |
| Deploy: Dockerfile, Caddy, systemd, install.sh | written | ❌ Docker not available on dev machine | `set -euo pipefail` | ✅ | verify on the VPS |
| Claude Code skill | ✅ | — | — | ✅ | |
| `instant_probe.h` | written | ✅ compiled with qcc (SDP 8.0, x86_64 + aarch64le, 0 warnings) | — | ✅ | [build](evidence/QNX_BUILD.md) · probes seen in real traces ([capture](evidence/QNX_CAPTURE.md)) |
| `instant-demo` | written | ✅ compiled with qcc (SDP 8.0, x86_64 + aarch64le, 0 warnings) | ✅ errno checks | ✅ | [build](evidence/QNX_BUILD.md) · ran on QNX 8.0 in VirtualBox, [real traces](evidence/QNX_CAPTURE.md) |
| `instant-capture.sh` | written | ❌ not run | `set -eu` | ✅ | **needs a QNX target** |
| Real QNX trace fixtures | ❌ | — | — | — | top priority |
| Demo video | ❌ | | | | |
| Codelab | seed in docs/guides/CAPTURE.md | | | | |

## Test results

`pnpm test` → 14 tests, 14 pass (trace engine 9, API 4, MCP 1). `pnpm typecheck` clean. Web: `tsc` clean, `vite build` 193 kB JS (62 kB gzip).
