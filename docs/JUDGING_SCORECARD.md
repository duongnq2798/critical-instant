# Judging scorecard

Weights are the official ones: four equally weighted criteria (25 % each). Scores are honest self-estimates out of 10, updated at each milestone.

_Last updated: 2026-11-30 (end of first build session)_

| Criterion | Weight | Score | Evidence | Weaknesses | Improvement actions |
|---|---|---|---|---|---|
| Technological Implementation | 25 % | **5/10** | Tested parser and engine (13 tests); traceprinter doc example parsed; deterministic root-cause rules; C probe and demo use real QNX APIs | Native code **not yet compiled** with qcc; **no real QNX trace** yet; wide-mode field formats unverified | Build on SDP 8.0, run on QEMU, commit real traces as test fixtures |
| Design | 25 % | **7/10** | Coherent workspace, signature "explain this miss" flow, provenance on every screen, designed loading/empty/error states, 62 kB gzip JS | No screenshot matrix at 390/768 yet; no light theme | Responsive review, polish timeline labels at narrow widths |
| Potential Impact | 25 % | **6/10** | Clear problem (deadline misses), CI gate, works with stock tools | Demonstrated only on simulated data | Real capture + a short story in the video |
| Innovation & AI Creativity | 25 % | **6/10** | Evidence-grounded findings with confidence rationale; MCP server; Claude Code skill | No LLM narrative feature yet | Optional AI explanation that cites only finding ids/evidence |

**Weighted estimate: 6.0 / 10.** The single largest lever is real QNX execution (criterion 1 and Stage 1 viability).
