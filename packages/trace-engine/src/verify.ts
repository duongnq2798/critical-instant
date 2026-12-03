import { compareAnalyses } from './compare.ts';
import { gapOverlap } from './model.ts';
import { fmtNs } from './stats.ts';
import { checkWindow, missContention, observedOverlap, resolveThread, threadStateTime, QueryError } from './query.ts';
import type { QueryContext } from './query.ts';

export type StateBucket = 'RUNNING' | 'READY' | 'SEND_REPLY' | 'OTHER';
/** A machine-checkable claim about a trace. Times are ns from trace start; threads are pid:tid (labels resolve when unique). */
export type Assertion =
  | { type: 'state_time'; thread: string; state: StateBucket; from: number; to: number; ns: number }
  | { type: 'cpu_share'; thread: string; cpu: number; from: number; to: number; ns: number }
  | { type: 'span_duration'; span: string; start: number; ns: number }
  | { type: 'span_count'; span: string; field: 'count' | 'violations'; value: number }
  | { type: 'ready_latency'; thread: string; percentile: 'p50' | 'p99' | 'max'; ns: number }
  | { type: 'unobserved'; from: number; to: number; ns: number }
  | { type: 'metric_delta'; subject: string; metric: string; baseline: number; candidate: number }
  | { type: 'preempted_by'; victim: string; culprit: string; from: number; to: number }
  | { type: 'miss_contention'; span: string; thread: string; ns: number; misses: number };
export interface Verdict { status: 'verified' | 'contradicted' | 'unverifiable'; actual?: number | string; note?: string }

/** Durations: within 5 % or 2 µs, whichever is larger. */
const closeNs = (claim: number, actual: number) => Math.abs(claim - actual) <= Math.max(0.05 * Math.abs(actual), 2_000);
/** Percentages and percentiles: within 5 %. */
const closeRel = (claim: number, actual: number) => (actual === 0 ? Math.abs(claim) < 1e-9 : Math.abs(claim - actual) <= 0.05 * Math.abs(actual));
const judge = (ok: boolean, actual: number | string, note?: string): Verdict => ({ status: ok ? 'verified' : 'contradicted', actual, ...(note ? { note } : {}) });
const unv = (note: string): Verdict => ({ status: 'unverifiable', note });
const STATES: StateBucket[] = ['RUNNING', 'READY', 'SEND_REPLY', 'OTHER'];
const isNum = (...xs: unknown[]) => xs.every((x) => typeof x === 'number' && Number.isFinite(x));

export function verifyAssertion(ctx: QueryContext, a: Assertion): Verdict {
  const m = ctx.model;
  if (!a || typeof a !== 'object') return unv('malformed assertion');
  try {
    switch (a.type) {
      case 'state_time': {
        const key = resolveThread(m, a.thread);
        if (!key) return unv(`unknown or ambiguous thread "${a.thread}"`);
        if (!isNum(a.ns)) return unv('ns must be a number');
        if (!STATES.includes(a.state)) return unv(`state must be one of ${STATES.join(', ')}`);
        checkWindow(m, a.from, a.to);
        // Straight from the thread's intervals (observed time only), without the readout's display filters.
        const r = threadStateTime(m, key, a.from, a.to);
        const actual = a.state === 'RUNNING' ? r.runNs : a.state === 'READY' ? r.readyNs : a.state === 'SEND_REPLY' ? r.ipcNs : r.otherNs;
        return judge(closeNs(a.ns, actual), actual);
      }
      case 'cpu_share': {
        const key = resolveThread(m, a.thread);
        if (!key) return unv(`unknown or ambiguous thread "${a.thread}"`);
        if (!isNum(a.ns, a.cpu)) return unv('cpu and ns must be numbers');
        const list = m.runByCpu[a.cpu];
        if (!list) return unv(`no CPU ${a.cpu}`);
        checkWindow(m, a.from, a.to);
        let actual = 0;
        for (const s of list) if (s.key === key) actual += observedOverlap(m, s.start, s.end, a.from, a.to);
        return judge(closeNs(a.ns, actual), actual);
      }
      case 'span_duration': {
        const cands = m.spans.filter((s) => s.name === a.span);
        if (!cands.length) return unv(`no span "${a.span}"`);
        if (!isNum(a.start, a.ns)) return unv('start and ns must be numbers');
        const s = cands.reduce((best, x) => (Math.abs(x.start - a.start) < Math.abs(best.start - a.start) ? x : best));
        if (Math.abs(s.start - a.start) > 10_000) return unv(`no "${a.span}" instance starts within 10 µs of ${a.start}`);
        return judge(closeNs(a.ns, s.duration), s.duration);
      }
      case 'span_count': {
        const sm = ctx.analysis.spans.find((s) => s.name === a.span);
        if (!sm) return unv(`no span "${a.span}"`);
        if (a.field !== 'count' && a.field !== 'violations') return unv('field must be count or violations');
        if (!isNum(a.value)) return unv('value must be a number');
        const actual = a.field === 'count' ? sm.stats.count : sm.violations;
        return judge(a.value === actual, actual);
      }
      case 'ready_latency': {
        const key = resolveThread(m, a.thread);
        const t = key ? ctx.analysis.threads.find((x) => x.key === key) : null;
        if (!t) return unv(`unknown or ambiguous thread "${a.thread}"`);
        const actual = t.readyLatency[a.percentile];
        if (!isNum(actual)) return unv(`no ${a.percentile} READY latency for this thread`);
        return judge(closeRel(a.ns, actual) || closeNs(a.ns, actual), actual);
      }
      case 'unobserved': {
        if (!isNum(a.ns)) return unv('ns must be a number');
        checkWindow(m, a.from, a.to);
        const actual = gapOverlap(m, a.from, a.to);
        return judge(closeNs(a.ns, actual), actual);
      }
      case 'metric_delta': {
        if (!ctx.baseline) return unv('no baseline trace in this investigation');
        const c = compareAnalyses(ctx.baseline.analysis, ctx.analysis);
        // Span subjects are named "span <name>" by the comparison; accept the bare span name too.
        const d = c.deltas.find((x) => x.metric === a.metric && (x.subject === a.subject || x.subject === `span ${a.subject}`));
        if (!d) return unv(`no compared metric "${a.metric}" for "${a.subject}"`);
        return judge(closeRel(a.baseline, d.baseline) && closeRel(a.candidate, d.candidate), `${d.baseline} -> ${d.candidate}`);
      }
      case 'preempted_by': {
        const v = resolveThread(m, a.victim);
        const c = resolveThread(m, a.culprit);
        if (!v || !c) return unv('unknown or ambiguous thread');
        checkWindow(m, a.from, a.to);
        const vt = m.threads.get(v)!;
        const ct = m.threads.get(c)!;
        if (vt.prio == null || ct.prio == null) return unv('thread priority unknown in this trace');
        // A thread can only keep another off a CPU if it runs at the same or a higher priority.
        if (ct.prio < vt.prio) return { status: 'contradicted', actual: 0, note: `culprit priority ${ct.prio} is below the victim's ${vt.prio}, so it cannot preempt it` };
        // Observed time the culprit was RUNNING while the victim was READY. Any CPU counts: the trace has no
        // affinity data, and on SMP a READY thread is kept off every CPU it could use (it may resume on another one).
        let overlap = 0;
        for (const r of vt.intervals) {
          if (r.state !== 'READY' || r.end <= a.from || r.start >= a.to) continue;
          for (const x of ct.intervals) {
            if (x.state !== 'RUNNING' || x.end <= r.start || x.start >= r.end) continue;
            overlap += observedOverlap(m, Math.max(r.start, x.start), Math.min(r.end, x.end), a.from, a.to);
          }
        }
        return judge(overlap >= 1_000, overlap, 'observed ns the culprit ran, at equal or higher priority, while the victim was READY');
      }
      case 'miss_contention': {
        const key = resolveThread(m, a.thread);
        if (!key) return unv(`unknown or ambiguous thread "${a.thread}"`);
        if (!isNum(a.ns, a.misses)) return unv('ns and misses must be numbers');
        const mc = missContention(m, a.span);
        const row = mc.contenders.find((x) => x.key === key);
        const ns = row?.ranNs ?? 0;
        const n = row?.misses ?? 0;
        return judge(closeNs(a.ns, ns) && a.misses === n, `${fmtNs(ns)} in ${n} of ${mc.missesExamined} misses`);
      }
      default:
        return unv(`unknown assertion type "${(a as { type?: unknown }).type}"`);
    }
  } catch (e) {
    if (e instanceof QueryError) return unv(e.message);
    throw e;
  }
}

const num = { type: 'number' };
const str = { type: 'string' };
const obj = (type: string, props: Record<string, unknown>) => ({
  type: 'object', additionalProperties: false,
  properties: { type: { type: 'string', enum: [type] }, ...props }, required: ['type', ...Object.keys(props)],
});
/** JSON Schema for one assertion. Times are ns from trace start; threads are pid:tid. */
export const ASSERTION_SCHEMA = {
  anyOf: [
    obj('state_time', { thread: str, state: { type: 'string', enum: ['RUNNING', 'READY', 'SEND_REPLY', 'OTHER'] }, from: num, to: num, ns: num }),
    obj('cpu_share', { thread: str, cpu: num, from: num, to: num, ns: num }),
    obj('span_duration', { span: str, start: num, ns: num }),
    obj('span_count', { span: str, field: { type: 'string', enum: ['count', 'violations'] }, value: num }),
    obj('ready_latency', { thread: str, percentile: { type: 'string', enum: ['p50', 'p99', 'max'] }, ns: num }),
    obj('unobserved', { from: num, to: num, ns: num }),
    obj('metric_delta', { subject: str, metric: str, baseline: num, candidate: num }),
    obj('preempted_by', { victim: str, culprit: str, from: num, to: num }),
    obj('miss_contention', { span: str, thread: str, ns: num, misses: num }),
  ],
};
