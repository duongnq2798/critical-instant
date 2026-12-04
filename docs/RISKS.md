# Risks

_Last updated: 2026-12-03_

| # | Risk | Likelihood | Impact | Mitigation | State |
|---|---|---|---|---|---|
| R1 | No real QNX trace → fails "genuinely builds for or runs on QNX 8.0" | — | Critical | Native code built with qcc ([build](evidence/QNX_BUILD.md)); two captures from QNX 8.0 in VirtualBox committed ([capture](evidence/QNX_CAPTURE.md)); `instant-rm` ran on the target ([evidence](evidence/QNX_DEV_INSTANT.md)) | ✅ resolved 2026-11-30 |
| R2 | Real traceprinter output differs from the docs' example | — | High | Three differences found on the first real capture, fixed, and pinned by a test on a real excerpt | ✅ resolved |
| R3 | `instant_demo.c` fails to compile on qcc | — | — | Compiles on qcc 12.2 with 0 warnings | ✅ resolved 2026-11-30 |
| R4 | Judges see synthetic data as fake telemetry | Low | High | Provenance on every screen, report, evidence card, MCP output and file header | mitigated |
| R5 | Video over 3 minutes or without on-device footage | — | High | 2:38, includes the QNX 8.0 target console | ✅ resolved |
| R6 | Timings from a VM mostly measure the hypervisor, not QNX | High | Medium | Said plainly in the README, Devpost text and evidence; unobserved time is measured and never attributed to a thread. Confirmed 2026-12-03: an unchanged baseline re-run fails the gate against the first baseline (25 regressions), so the fix run cannot show PASS on the VM; published as recorded. A capture on real hardware would remove it | open: needs hardware (the team has none) |
| R7 | The AI investigator names only one of the two injected changes on the real capture | Medium | Medium | Published as recorded; the engine's own findings name both. A re-run with miss contention in its tools named the load threads (26/26 verified, 2026-12-04) but read the sensor's slowdown as VM stalls | mitigated: both runs published; neither names both changes alone |
| R8 | Performance on very large traces (millions of events) | Medium | Medium | 2 s / 60k events measured; streaming parser if needed | open |
| R9 | Deadline 2026-12-15 14:00 ET | — | Critical | Entry submitted 2026-12-01; edits continue until the deadline | mitigated |
