# Project brief

**Problem.** Real-time QNX systems fail in time. Finding why a periodic task missed its deadline means reading thousands of kernel trace events by hand, and timing regressions slip through CI because nothing checks them.

**Users.** QNX engineers on automotive, robotics, industrial and medical control software. Second reader: the integrator or safety engineer who did not write the code but must sign off that timing still holds after a change. The regression report is written for them.

**60-second answers.** What: explains deadline misses in QNX kernel traces and gates timing regressions. Why trust it: deterministic, every finding cites trace windows, provenance is always shown. How to start: `obsidian analyze trace.txt`, or open the demo.

**Metaphor.** The budget line: each run is a bar against its deadline; a miss crosses the line and opens its own evidence.

**Signature interaction.** Explain this miss: a red bar opens the timeline window showing who held the CPUs.

**Cut order (first to drop).** Light theme → OpenAPI file → Python SDK → LLM narrative. **Never cut:** real QNX capture, provenance labels, evidence on every finding, regression gate.
