import { ASSERTION_SCHEMA, QueryError, overview, resolveThread, spanInstances, threadMetricsOf, threadStates, windowStats } from '../../trace-engine/src/index.ts';
import type { QueryContext } from '../../trace-engine/src/index.ts';

const n = { type: 'number' } as const;
const s = { type: 'string' } as const;
const o = (props: Record<string, unknown>, required: string[]) => ({ type: 'object' as const, additionalProperties: false, properties: props, required });

/** Read-only tools over one trace, plus submit_report. Times are ns from trace start; threads are pid:tid. */
export const TOOL_DEFS = [
  { name: 'overview', description: 'Trace summary: provenance, duration, CPUs, unobserved ns, probe spans with budgets and misses, findings (id, rule, severity, title), and the baseline comparison when one was given. Call this first.', input_schema: o({}, []) },
  { name: 'finding', description: 'Full detail of one finding: evidence windows (ns from trace start), subject threads (pid:tid), metrics, confidence.', input_schema: o({ id: s }, ['id']) },
  { name: 'span_instances', description: 'Instances of a probe span, worst-first or in time order, with duration, whether over budget, and unobserved ns inside it.', input_schema: o({ name: s, order: { type: 'string', enum: ['worst', 'first'] }, limit: n }, ['name', 'order', 'limit']) },
  { name: 'window_stats', description: 'For [from_ns, to_ns]: ns per thread RUNNING / READY / SEND+REPLY / other, per-CPU busy ns with top threads, and unobserved ns.', input_schema: o({ from_ns: n, to_ns: n }, ['from_ns', 'to_ns']) },
  { name: 'thread_states', description: 'State intervals (state, start, end, cpu) of one thread inside [from_ns, to_ns], max 200.', input_schema: o({ thread: s, from_ns: n, to_ns: n }, ['thread', 'from_ns', 'to_ns']) },
  { name: 'thread_metrics', description: 'Whole-trace metrics for one thread: CPU %, READY latency stats (ns), blocked ns by state.', input_schema: o({ thread: s }, ['thread']) },
  {
    name: 'submit_report',
    description: 'Submit the final report. Every factual statement goes in claims with a machine-checkable assertion; the engine recomputes each one. Opinions go in interpretation. Call exactly once when done (once more only if asked to correct).',
    input_schema: o({
      summary: s,
      cause: o({ category: { type: 'string', enum: ['preemption', 'ipc_server', 'interrupt', 'cpu_saturation', 'unobserved', 'none', 'other'] }, threads: { type: 'array', items: s }, statement: s }, ['category', 'threads', 'statement']),
      claims: { type: 'array', items: o({ statement: s, assertion: ASSERTION_SCHEMA }, ['statement', 'assertion']) },
      interpretation: { type: 'array', items: s },
      next_steps: { type: 'array', items: s },
    }, ['summary', 'cause', 'claims', 'interpretation', 'next_steps']),
  },
];

const num = (v: unknown, name: string) => {
  const x = Number(v);
  if (v === undefined || v === null || !Number.isFinite(x)) throw new QueryError(`${name} must be a number`);
  return x;
};

/** Executes a read-only tool. Errors come back as { ok: false } so the model can correct itself. */
export function runTool(ctx: QueryContext, name: string, input: Record<string, unknown>): { ok: boolean; content: string; window?: [number, number] } {
  try {
    switch (name) {
      case 'overview': return { ok: true, content: JSON.stringify(overview(ctx)) };
      case 'finding': {
        const f = ctx.analysis.findings.find((x) => x.id === input.id);
        if (!f) throw new QueryError(`no finding ${String(input.id)}`);
        return { ok: true, content: JSON.stringify(f) };
      }
      case 'span_instances':
        return { ok: true, content: JSON.stringify(spanInstances(ctx.model, String(input.name), input.order === 'first' ? 'first' : 'worst', num(input.limit ?? 10, 'limit'))) };
      case 'window_stats': {
        const from = num(input.from_ns, 'from_ns'), to = num(input.to_ns, 'to_ns');
        const w = windowStats(ctx.model, from, to);
        return { ok: true, content: JSON.stringify({ ...w, threads: w.threads.slice(0, 15) }), window: [from, to] };
      }
      case 'thread_states': {
        const from = num(input.from_ns, 'from_ns'), to = num(input.to_ns, 'to_ns');
        return { ok: true, content: JSON.stringify(threadStates(ctx.model, String(input.thread), from, to)), window: [from, to] };
      }
      case 'thread_metrics': {
        const key = resolveThread(ctx.model, String(input.thread));
        const t = key ? threadMetricsOf(ctx.analysis, key) : null;
        if (!t) throw new QueryError(`unknown or ambiguous thread "${String(input.thread)}"`);
        return { ok: true, content: JSON.stringify(t) };
      }
      default:
        throw new QueryError(`unknown tool ${name}`);
    }
  } catch (e) {
    if (e instanceof QueryError) return { ok: false, content: `error: ${e.message}` };
    throw e;
  }
}
