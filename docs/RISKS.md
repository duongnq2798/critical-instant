# Risks

| # | Risk | Likelihood | Impact | Mitigation | Owner |
|---|---|---|---|---|---|
| R1 | No QNX SDP / target on the dev machine → native code never compiled, no real trace → fails "genuinely builds for or runs on QNX 8.0" | High until resolved | **Critical** | User installs SDP 8.0 via QNX Everywhere; build on QEMU x86_64; commit real captures | user + agent |
| R2 | Real traceprinter output differs from the docs' example (wide-mode params, user-event rendering) | Medium | High | Tolerant parser; diagnostics; add real fixtures and fix within a day | agent |
| R3 | `obsidian_demo.c` compile errors on qcc (e.g. `pthread_setname_np`, `stdatomic.h`) | Medium | Medium | Small, standard API surface; fix on first compile | agent |
| R4 | Judges see synthetic data as fake telemetry | Low (labelled everywhere) | High | Provenance badge on every screen, file header, reports, MCP output | agent |
| R5 | Video exceeds 3 minutes or lacks on-device footage | Medium | High | Script to 2:40; show QEMU terminal capture | user |
| R6 | Deadline 2026-12-15 14:00 ET | — | Critical | Freeze features by 12-12; submission dry-run 12-13 | user |
| R7 | Performance on very large traces (millions of events) | Medium | Medium | 2 s/60k events measured; streaming parser if needed | agent |
