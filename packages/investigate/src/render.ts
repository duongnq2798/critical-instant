import { fmtNs } from '../../trace-engine/src/index.ts';
import type { InvestigationRun, VerifiedClaim } from './run.ts';

const tag = { verified: '[verified]', contradicted: '[CONTRADICTED]', unverifiable: '[unverifiable]' } as const;
const NS_TYPES = new Set(['state_time', 'cpu_share', 'span_duration', 'ready_latency', 'unobserved', 'preempted_by']);

/** The recomputed value, in time units only for assertions that measure time. */
export function actualText(c: VerifiedClaim): string {
  const v = c.verdict.actual;
  return typeof v === 'number' && NS_TYPES.has(c.assertion.type) ? fmtNs(v) : String(v);
}

export function renderRunText(run: InvestigationRun): string {
  const head = `Investigation of ${run.trace.name} (${run.trace.provenance})${run.baseline ? ` vs ${run.baseline.name}` : ''} · ${run.model} · ${run.steps.length} tool calls · $${run.usage.costUsd.toFixed(2)}`;
  if (!run.report) return `${head}\nNo report (${run.stopReason}).`;
  const r = run.report;
  const note = (c: VerifiedClaim) =>
    c.verdict.status === 'contradicted' ? ` (trace says ${actualText(c)})` : c.verdict.status === 'unverifiable' ? ` (${c.verdict.note})` : '';
  return [
    head, '', `Summary (not checked): ${r.summary}`, '',
    `Cause (not checked; ${r.cause.category}${r.cause.threads.length ? `: ${r.cause.threads.join(', ')}` : ''}): ${r.cause.statement}`, '',
    'Claims, each recomputed from the trace:',
    ...r.claims.map((c) => `  ${tag[c.verdict.status]} ${c.statement}${note(c)}`),
    ...(r.interpretation.length ? ['', 'Interpretation (not checked):', ...r.interpretation.map((x) => `  - ${x}`)] : []),
    ...(r.next_steps.length ? ['', 'Next steps:', ...r.next_steps.map((x) => `  - ${x}`)] : []),
  ].join('\n');
}

export function renderRunMarkdown(run: InvestigationRun): string {
  return '```\n' + renderRunText(run) + '\n```\n';
}
