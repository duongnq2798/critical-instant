import { gapOverlap, threadLabel } from './model.ts';
import { compareAnalyses } from './compare.ts';
import { fmtNs } from './stats.ts';
import type { Analysis, ThreadMetrics, TraceModel } from './types.ts';

/** A question the trace cannot answer as asked (bad window, unknown thread). Callers turn it into an error result. */
export class QueryError extends Error {}

export interface QueryContext { name: string; model: TraceModel; analysis: Analysis; baseline?: { name: string; model: TraceModel; analysis: Analysis } }
export interface WindowThreadRow { key: string; label: string; prio: number | null; runNs: number; readyNs: number; ipcNs: number; otherNs: number }
export interface WindowStats {
  from: number; to: number; durationNs: number; unobservedNs: number;
  threads: WindowThreadRow[];
  cpus: { cpu: number; busyNs: number; top: { key: string; label: string; ns: number }[] }[];
}

/** Throws QueryError unless [from, to] is a forward window that overlaps the trace. */
export function checkWindow(model: TraceModel, from: number, to: number) {
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) throw new QueryError(`window must have to > from (got ${from}, ${to})`);
  if (to <= model.start || from >= model.end) throw new QueryError(`window ${fmtNs(from)}..${fmtNs(to)} is outside the trace (0..${fmtNs(model.end)})`);
}

const isKernelIdle = (label: string, prio: number | null) => prio === 0 && /idle/.test(label);

/** Accepts "pid:tid", "process/name", "name", or a label ending in "[pid:tid]". Returns null unless exactly one thread matches. */
export function resolveThread(model: TraceModel, ref: string): string | null {
  const r = String(ref ?? '').trim();
  if (model.threads.has(r)) return r;
  const m = /\[(\d+:\d+)\]\s*$/.exec(r);
  if (m && model.threads.has(m[1])) return m[1];
  const hits = [...model.threads.values()].filter((t) => {
    const l = threadLabel(t).replace(/\s*\[\d+:\d+\]$/, '');
    return l === r || t.name === r;
  });
  return hits.length === 1 ? hits[0].key : null;
}

/**
 * Overlap of [s, e] with [from, to], minus the unobserved stretches (no event on any CPU) inside it.
 * A thread's state is only known while the trace is observing, so gap time is never credited to a thread or CPU.
 */
export function observedOverlap(model: TraceModel, s: number, e: number, from: number, to: number): number {
  const a = Math.max(s, from);
  const b = Math.min(e, to);
  return b > a ? b - a - gapOverlap(model, a, b) : 0;
}

/** Observed ns one thread spent per state bucket in [from, to]. No display filtering: this is the verifier's ground truth. */
export function threadStateTime(model: TraceModel, key: string, from: number, to: number) {
  const r = { runNs: 0, readyNs: 0, ipcNs: 0, otherNs: 0 };
  const th = model.threads.get(key);
  if (!th) return r;
  for (const iv of th.intervals) {
    if (iv.end <= from) continue;
    if (iv.start >= to) break;
    const o = observedOverlap(model, iv.start, iv.end, from, to);
    if (iv.state === 'RUNNING') r.runNs += o;
    else if (iv.state === 'READY') r.readyNs += o;
    else if (iv.state === 'SEND' || iv.state === 'REPLY') r.ipcNs += o;
    else r.otherNs += o;
  }
  return r;
}

/** Observed time each thread spent per state in [from, to], per-CPU occupancy, and unobserved time. */
export function windowStats(model: TraceModel, from: number, to: number): WindowStats {
  checkWindow(model, from, to);
  const d = to - from;
  const threads: WindowThreadRow[] = [];
  for (const th of model.threads.values()) {
    const label = threadLabel(th);
    if (th.idle || isKernelIdle(label, th.prio)) continue;
    const r: WindowThreadRow = { key: th.key, label, prio: th.prio, ...threadStateTime(model, th.key, from, to) };
    // Threads message-blocked for the whole range (e.g. a shell waiting on a terminal) did not compete for a CPU.
    const parked = r.runNs + r.readyNs === 0 && r.ipcNs >= 0.99 * d;
    if (r.runNs + r.readyNs + r.ipcNs > 0 && !parked) threads.push(r);
  }
  threads.sort((p, q) => q.runNs + q.readyNs - (p.runNs + p.readyNs) || q.ipcNs - p.ipcNs);
  const cpus = model.runByCpu.map((list, cpu) => {
    const by = new Map<string, number>();
    let busyNs = 0;
    for (const s of list) {
      if (s.start >= to) break;
      const o = observedOverlap(model, s.start, s.end, from, to);
      if (!o) continue;
      if (model.threads.get(s.key)?.idle) continue;
      busyNs += o;
      by.set(s.key, (by.get(s.key) ?? 0) + o);
    }
    const top = [...by].sort((p, q) => q[1] - p[1]).slice(0, 3).map(([key, ns]) => ({ key, label: threadLabel(model.threads.get(key)), ns }));
    return { cpu, busyNs, top };
  });
  return { from, to, durationNs: d, unobservedNs: gapOverlap(model, from, to), threads, cpus };
}

export function spanInstances(model: TraceModel, name: string, order: 'worst' | 'first', limit: number) {
  const budget = model.budgets.get(name);
  const all = model.spans.filter((s) => s.name === name);
  if (!all.length) throw new QueryError(`no span named "${name}"; spans: ${[...new Set(model.spans.map((s) => s.name))].join(', ')}`);
  const sorted = order === 'worst' ? [...all].sort((a, b) => b.duration - a.duration) : all;
  return sorted.slice(0, Math.max(1, Math.min(limit, 50))).map((s) => ({
    start: s.start, durationNs: s.duration, overBudget: budget != null && s.duration > budget, unobservedNs: gapOverlap(model, s.start, s.end),
  }));
}

export function threadStates(model: TraceModel, thread: string, from: number, to: number, cap = 200) {
  checkWindow(model, from, to);
  const key = resolveThread(model, thread);
  if (!key) throw new QueryError(`unknown or ambiguous thread "${thread}"; use pid:tid`);
  return model.threads.get(key)!.intervals.filter((i) => i.end > from && i.start < to).slice(0, cap).map((i) => ({ state: i.state, start: i.start, end: i.end, cpu: i.cpu }));
}

export function threadMetricsOf(analysis: Analysis, key: string): ThreadMetrics | null {
  return analysis.threads.find((t) => t.key === key) ?? null;
}

export function overview(ctx: QueryContext) {
  const a = ctx.analysis;
  return {
    trace: ctx.name,
    provenance: a.meta.provenance,
    durationNs: a.meta.durationNs,
    cpus: a.meta.cpuCount,
    unobservedNs: a.meta.silentNs,
    spans: a.spans.map((s) => ({ name: s.name, thread: s.thread, count: s.stats.count, budgetNs: s.budgetNs, violations: s.violations, p99Ns: s.stats.p99, maxNs: s.stats.max })),
    findings: a.findings.map((f) => ({ id: f.id, rule: f.rule, severity: f.severity, title: f.title })),
    baseline: ctx.baseline ? { trace: ctx.baseline.name, comparison: summarizeComparison(ctx) } : null,
  };
}

function summarizeComparison(ctx: QueryContext) {
  const c = compareAnalyses(ctx.baseline!.analysis, ctx.analysis);
  return { verdict: c.verdict, regressions: c.regressions.map((d) => ({ subject: d.subject, metric: d.metric, baseline: d.baseline, candidate: d.candidate, unit: d.unit })) };
}
