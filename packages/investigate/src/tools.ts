import { ASSERTION_SCHEMA, QueryError, missContention, overview, resolveThread, spanInstances, threadMetricsOf, threadStates, windowStats } from '../../trace-engine/src/index.ts';
import type { QueryContext } from '../../trace-engine/src/index.ts';

const n = { type: 'number' } as const;
const s = { type: 'string' } as const;
const o = (props: Record<string, unknown>, required: string[]) => ({ type: 'object' as const, additionalProperties: false, properties: props, required });

/** Read-only tools over one trace, plus submit_report. Times are ns from trace start; threads are pid:tid. */
export const TOOL_DEFS = [
  { name: 'overview', description: 'Trace summary: provenance, duration, CPUs, unobserved ns, probe spans with budgets and misses, findings (id, rule, severity, title), and the baseline comparison when one was given. Call this first.', input_schema: o({}, []) },
  { name: 'miss_contention', description: 'For a probe span with a budget: across every fully observed over-budget instance (not only the worst), the threads that ran on any CPU while the span\'s thread was READY. Per thread: ranNs, misses (how many misses it appeared in), prio, atOrAbovePrio, and inBaseline (false = this thread does not exist in the baseline). overview includes the top 6.', input_schema: o({ span: s }, ['span']) },
  { name: 'finding', description: 'Full detail of one finding: evidence windows (ns from trace start), subject threads (pid:tid), metrics, confidence.', input_schema: o({ id: s }, ['id']) },
  { name: 'span_instances', description: 'Instances of a probe span, worst-first or in time order, with duration, whether over budget, and unobserved ns inside it.', input_schema: o({ name: s, order: { type: 'string', enum: ['worst', 'first'] }, limit: n }, ['name', 'order', 'limit']) },
  { name: 'window_stats', description: 'For [from_ns, to_ns]: ns per thread RUNNING / READY / SEND+REPLY / other, per-CPU busy ns with top threads, and unobserved ns.', input_schema: o({ from_ns: n, to_ns: n }, ['from_ns', 'to_ns']) },
  { name: 'thread_states', description: 'State intervals (state, start, end, cpu) of one thread inside [from_ns, to_ns], max 200.', input_schema: o({ thread: s, from_ns: n, to_ns: n }, ['thread', 'from_ns', 'to_ns']) },
  { name: 'message_pairs', description: 'Message-passing pairs paired exactly from COMM events (client pid:tid -> receiving server pid:tid): count, round trip and send-to-receive stats (ns), MsgError count. Busiest first, max 15. Also chains: multi-hop paths (client -> server -> that server\'s server ...) where a server sent while serving a message, with per-hop round-trip stats and nestedShare (share of the outer round trip spent in hop 2); max 10. Optional thread keeps pairs and chains that include it.', input_schema: o({ thread: s }, []) },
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
      case 'miss_contention':
        return { ok: true, content: JSON.stringify(missContention(ctx.model, String(input.span), ctx.baseline?.model)) };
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
      case 'message_pairs': {
        if (ctx.analysis.ipc === undefined) return { ok: true, content: JSON.stringify({ pairs: [], note: 'This analysis was stored by an older version, before message pairing. Analyze the trace again to pair message passing.' }) };
        const pairs = ctx.analysis.ipc;
        if (!ctx.model.messages.length) return { ok: true, content: JSON.stringify({ pairs: [], note: 'No COMM class events in this trace, so message passing cannot be paired.' }) };
        let list = pairs;
        let chains = ctx.analysis.ipcChains ?? [];
        if (input.thread !== undefined && input.thread !== '') {
          const key = resolveThread(ctx.model, String(input.thread));
          if (!key) throw new QueryError(`unknown or ambiguous thread "${String(input.thread)}"`);
          list = pairs.filter((p) => p.client === key || p.server === key);
          chains = chains.filter((c) => c.path.includes(key));
        }
        return { ok: true, content: JSON.stringify({ pairs: list.slice(0, 15), chains: chains.slice(0, 10) }) };
      }
      default:
        throw new QueryError(`unknown tool ${name}`);
    }
  } catch (e) {
    if (e instanceof QueryError) return { ok: false, content: `error: ${e.message}` };
    throw e;
  }
}
