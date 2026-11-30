// Re-checks every recorded investigation with the current verifier. FREE: no model calls.
// Rebuilds each run's traces, recomputes each claim's verdict, and reports any verdict that changed.
//   node scripts/reverify-investigations.ts            report only
//   node scripts/reverify-investigations.ts --write    also store the new verdicts in the run files
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { analyzeTrace, parseTraceText, simulate, SCENARIOS, verifyAssertion } from '../packages/trace-engine/src/index.ts';
import type { QueryContext } from '../packages/trace-engine/src/index.ts';
import type { InvestigationRun } from '../packages/investigate/src/index.ts';

const write = process.argv.includes('--write');
const load = (text: string) => analyzeTrace(parseTraceText(text));
const qnx = (f: string) => load(gunzipSync(readFileSync(`examples/traces/${f}`)).toString('utf8'));
const FAULTS: Record<string, object> = {
  none: {}, hog: { hog: true }, slowServer: { slowServer: true }, combined: { hog: true, slowServer: true, irqStorm: true },
};

function contextFor(run: InvestigationRun): QueryContext {
  const n = run.trace.name;
  if (n === 'qnx-regression') return { name: n, ...qnx('qnx80-vbox-regression.txt.gz'), baseline: { name: 'qnx-baseline', ...qnx('qnx80-vbox-baseline.txt.gz') } };
  if (n === 'sample-regression') return { name: n, ...load(simulate(SCENARIOS.regression)), baseline: { name: 'sample-baseline', ...load(simulate(SCENARIOS.baseline)) } };
  const m = /^(\w+)-s(\d+)$/.exec(n);
  if (!m || !(m[1] in FAULTS)) throw new Error(`no recipe for trace ${n}`);
  const seed = Number(m[2]);
  const base = { ...SCENARIOS.baseline, seed, name: `baseline-s${seed}` };
  return { name: n, ...load(simulate({ ...base, name: n, faults: FAULTS[m[1]] })), baseline: { name: base.name, ...load(simulate(base)) } };
}

const files = [
  ...readdirSync('examples/investigations').filter((f) => f.endsWith('.json')).map((f) => `examples/investigations/${f}`),
  ...readdirSync('examples/investigations/eval').filter((f) => f.endsWith('.json')).map((f) => `examples/investigations/eval/${f}`),
];
let flips = 0;
for (const file of files) {
  const run = JSON.parse(readFileSync(file, 'utf8')) as InvestigationRun;
  if (!run.report) continue;
  const ctx = contextFor(run);
  const misses = (c: { analysis: QueryContext['analysis'] }) => c.analysis.spans.find((s) => s.name === 'control_cycle')?.violations ?? 0;
  const tally = { verified: 0, contradicted: 0, unverifiable: 0 };
  for (const c of run.report.claims) {
    const v = verifyAssertion(ctx, c.assertion);
    tally[v.status]++;
    if (v.status !== c.verdict.status) {
      flips++;
      console.log(`  FLIP ${file}: "${c.statement}" ${c.verdict.status} -> ${v.status} (actual ${String(v.actual)}${v.note ? `; ${v.note}` : ''})`);
    }
    c.verdict = v;
  }
  console.log(`${file}: control_cycle misses ${ctx.baseline ? misses(ctx.baseline) : '-'} -> ${misses(ctx)}; ${tally.verified} / ${tally.contradicted} / ${tally.unverifiable}`);
  if (write) writeFileSync(file, JSON.stringify(run, null, 1));
}
console.log(`${flips} verdict(s) changed${write ? '; run files updated' : ''}.`);
