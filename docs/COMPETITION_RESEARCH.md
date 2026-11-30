# Competition research

Source of truth: the official rules at <https://qnx.devpost.com/rules>, read in full on **2026-11-30** (the site is behind a bot check, so automated fetches fail; it was read in a real browser). Third-party listings were used only to cross-check and are not relied on.

## Dates (Eastern Time)

| Milestone | Date |
|---|---|
| Submission period | 2026-11-02 11:00 → **2026-12-15 14:00** |
| Judging + community voting | 2027-01-15 → 2027-01-29 |
| Winners announced | ~2027-02-04 |

## What qualifies

A working project that runs on or targets QNX 8.0, either:
- software that runs on QNX 8.0 (any supported hardware, including QEMU), **or**
- **a host-based tool on Windows, macOS or Linux that builds, tests, analyzes or otherwise supports software targeting QNX 8.0.** ← Critical Instant

Requirements that shape our work:
- Public GitHub/GitLab/Bitbucket repo with an open-source licence visible in the About section.
- "The repository must show that the project genuinely builds for or runs on QNX 8.0, not merely that QNX 8.0 is named in the README." For host tools the rules accept "output or functionality specifically intended to build, analyze, test, deploy, debug, or manage software for QNX 8.0" — and ask entrants to point reviewers at the relevant files, functions or output.
- Build and run instructions naming the QNX version, the target (hardware or QEMU) and the toolchain.
- Demo video **under 3 minutes** on YouTube, showing the project functioning on the device it was built for. No third-party trademarks or copyrighted music without permission.
- One category per submission. New project (or significantly updated) within the period.

## Categories and prizes

| Prize | Amount |
|---|---|
| **Grand Prize** (all submissions) | $10,000 + podcast episode + coffee chat with the QNX CEO |
| Best of each category (5) — incl. **Developer Tooling & Host Tools** | $4,000 + exec coffee chat |
| Category runner-up (5) | $2,000 |
| Honorable mentions (3) | $1,000 |
| Bonus: **Best Codelab / Tutorial** | $3,500 |
| Bonus: **Best use of QNX-specific Technologies** | $3,500 |
| Community Choice | blog/social feature + swag |

A project can win **one overall prize, one bonus prize and Community Choice**.

## Judging

Stage 1 is pass/fail on viability (fits the theme, applies the required SDK). Stage 2 uses four **equally weighted** criteria:

1. **Technological Implementation** — how well built, how effectively it uses QNX 8.0; real, non-trivial engineering that genuinely builds for or runs on QNX.
2. **Design** — a complete, coherent product experience, not just a proof of concept.
3. **Potential Impact** — a credible, specific case for a real problem in a market QNX serves, and why a real-time foundation like QNX is the right choice.
4. **Innovation & AI Creativity** — creative, non-obvious use of QNX and genuine understanding of the problem space.

Tie-break order follows the criteria order above, so Technological Implementation matters most in a tie.

Bonus criteria:
- **Codelab/Tutorial:** authored during the period, teaches a task on or for QNX 8.0; need not relate to the project.
- **QNX-specific technologies:** the most creative/impactful/sophisticated use of QNX's unique capabilities — native message passing, resource managers, microkernel architecture, startup/boot customization, real-time services, security policies.

## QNX technical facts verified (SDP 8.0 docs)

See [QNX_INTEGRATION.md](QNX_INTEGRATION.md) for the full list with URLs. Key ones: `TraceEvent()` signature and command set; user events need no ability while buffer control needs `PROCMGR_AID_TRACE`; `tracelogger` and `traceprinter` options and default output format; `libtraceparser` call order; trace thread-state names (`THRUNNING`, `THREADY`, `THSEND`, …).

## Competitive landscape (evidence only)

- **QNX Momentics IDE System Profiler** is the incumbent for viewing kernel traces: a desktop GUI. We found no evidence of a scriptable, CI-gating or AI-accessible (MCP) path for timing regressions in it. We do not claim it lacks any feature we did not check.
- A Devpost project page found by search (`ifslint`, Developer Tooling category) could not be read (HTTP 403), so it is not characterised here.
- We do not know the number of competing submissions and make no claims about category competitiveness.
