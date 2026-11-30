// One paid smoke run of `investigate` on the synthetic regression. Prints steps, verdicts and cost.
import { analyzeTrace, parseTraceText, simulate, SCENARIOS } from '../packages/trace-engine/src/index.ts';
import { investigate } from '../packages/investigate/src/index.ts';
import { writeFileSync, mkdirSync } from 'node:fs';

const r = analyzeTrace(parseTraceText(simulate(SCENARIOS.regression)));
const run = await investigate({ ctx: { name: 'sample-regression', ...r }, onStep: (s) => console.log(s.i, s.tool, s.ok ? '' : '(error)') });
mkdirSync('.superpowers/smoke', { recursive: true });
writeFileSync('.superpowers/smoke/smoke-run.json', JSON.stringify(run, null, 1));
console.log(JSON.stringify({ stop: run.stopReason, usage: run.usage, cause: run.report?.cause, verdicts: run.report?.claims.map((c) => c.verdict.status), rounds: run.report?.correctionRounds }, null, 1));
