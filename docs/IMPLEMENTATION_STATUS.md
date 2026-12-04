# Implementation status

_Last updated: 2026-12-03_

Definition of done: works · tested · handles errors · documented · integrated · demonstrable.

## On the QNX 8.0 target

| Component | State | Evidence |
|---|---|---|
| `instant_probe.h` (probe macros over `TraceEvent()` user events) | ✅ built with qcc (SDP 8.0, x86_64 + aarch64le, 0 warnings under `-Wall -Wextra`); probes seen in real traces | [build](evidence/QNX_BUILD.md) · [capture](evidence/QNX_CAPTURE.md) |
| `instant-demo` (1 kHz control loop + `MsgSend` sensor server + optional prio-55 load) | ✅ built with qcc; ran on QNX 8.0 in VirtualBox | [capture](evidence/QNX_CAPTURE.md) |
| `instant-capture.sh` | ✅ run on the target to record both committed captures | [capture](evidence/QNX_CAPTURE.md) |
| `instant-rm` resource manager (`/dev/instant`, `iofunc`/`dispatch`) | ✅ built with qcc; ran on QNX 8.0; counts match the demo exactly | [evidence](evidence/QNX_DEV_INSTANT.md) |
| Real QNX trace fixtures | ✅ `examples/traces/qnx80-vbox-{baseline,regression,fix,baseline-rerun,live-rm}.txt.gz` + an excerpt pinned by a parser test | [capture](evidence/QNX_CAPTURE.md) (commands, sha256) |
| Run on real hardware (Raspberry Pi, or a VM with dedicated cores) | ❌ not done | All captures come from QNX 8.0 in VirtualBox; absolute timings partly measure the hypervisor |

## On the host

| Feature | Works | Tested | Errors handled | Documented | Notes |
|---|---|---|---|---|---|
| traceprinter parser | ✅ | ✅ doc example, real-capture excerpt, wrap, malformed, empty | ✅ diagnostics | ✅ | |
| Thread-state model, spans, IRQ, kernel calls, trace gaps | ✅ | ✅ | ✅ | ✅ | silent stretches are counted as unobserved, never blamed on a thread |
| 9 analysis rules + root-cause attribution | ✅ | ✅ scenario and real-capture tests | ✅ | ✅ | thresholds configurable via CLI flags |
| Message passing: exact client → server pairing from COMM events | ✅ | ✅ | ✅ | ✅ | |
| Multi-hop message chains (incl. QNX system processes) | ✅ | ✅ | ✅ | ✅ | gated in `compare` only with `--gate-chains` |
| Regression comparison (`instant compare`, exit 1 on regression) | ✅ | ✅ | ✅ | ✅ | real captures: FAIL, 20 regressions; runs in CI. On the VM an unchanged baseline re-run also fails (25), so the fix run cannot pass it there ([evidence](evidence/QNX_CAPTURE.md#the-fix-run-recorded-2026-12-03)) |
| Critical instant scene + orrery view | ✅ | ✅ engine and geometry tests | ✅ empty and fallback picks | ✅ | pick rule printed on screen |
| Markdown report, PNG evidence card | ✅ | ✅ | — | ✅ | provenance printed on both |
| AI investigator with claim verification | ✅ | ✅ | ✅ one correction round | ✅ | [eval](evidence/INVESTIGATE_EVAL.md): 8/8 simulator causes, 78 claims verified, 0 contradicted; real capture: run 1 13/13 verified, named the slower server; run 2 26/26 verified, named the load threads |
| `instant live` (reads `/dev/instant`) | ✅ | ✅ | ✅ | ✅ | `--fail-on-miss` gate |
| Scheduler simulator (synthetic data) | ✅ | ✅ deterministic | — | ✅ | always labelled synthetic |
| CLI | ✅ | ✅ | ✅ validation, binary .kev detection | ✅ | |
| HTTP API | ✅ | ✅ incl. auth, upload validation | ✅ consistent error JSON | ✅ | no OpenAPI file |
| MCP server (read-only, incl. `verify_claims`) | ✅ | ✅ handshake, tools, sandbox | ✅ | ✅ | |
| Claude Code skill | ✅ | — | — | ✅ | |
| Web workspace | ✅ | ✅ unit tests; screenshot matrix (390/768/1440 px, reduced motion) run by hand | ✅ loading / empty / error | ✅ | no e2e tests in CI |
| Public demo | ✅ | — | ✅ | ✅ | GitHub Pages (engine in the browser) + a read-only VPS instance |
| Deploy files: Dockerfile, Caddy, systemd, install.sh | written | ❌ not used | `set -euo pipefail` | ✅ docs/guides/DEPLOY.md | the VPS demo runs the API directly |

## Submission

| Item | State |
|---|---|
| Demo video (< 3 min, public) | ✅ 2:38, https://youtu.be/9hbdLSTIGXU |
| Codelab | ✅ [docs/guides/CODELAB.md](guides/CODELAB.md) |
| Build and run instructions (SDP 8.0, target, toolchain) | ✅ README + [docs/guides/CAPTURE.md](guides/CAPTURE.md) |
| Licence | ✅ Apache-2.0 |

## Test results

`pnpm test` → 144 tests, 144 pass (trace engine 71, investigator 13, API 9, CLI 3, MCP 2, web 46). CI also runs `pnpm typecheck`, the colour-contrast gate and a 90 kB first-load JS gate (currently 87.3 kB gzip; the Story and Compare pages load as their own chunks).
