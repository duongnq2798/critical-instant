import { gapOverlap, threadLabel, whoRan } from './model.ts';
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

export interface Contender {
  key: string; label: string; prio: number | null;
  /** Observed ns this thread ran, on any CPU, while the span's thread was READY inside a fully observed miss. */
  ranNs: number;
  /** Fully observed misses in which it ran while the span's thread was READY. */
  misses: number;
  /** Runs at the span thread's priority or higher, so it can keep that thread off a CPU. */
  atOrAbovePrio: boolean;
  /** Whether a thread with the same process/name exists in the baseline trace (null without a baseline, or for unnamed processes). */
  inBaseline: boolean | null;
}
export interface MissContention {
  span: string; thread: string; prio: number | null; budgetNs: number;
  /** Over-budget instances with no unobserved time inside, which are the only ones measured. */
  missesExamined: number; missesWithGaps: number;
  /** Observed ns the span's thread was READY inside the examined misses. */
  readyNs: number;
  contenders: Contender[];
}

const bareLabel = (model: TraceModel, key: string) => threadLabel(model.threads.get(key)).replace(/\s*\[\d+:\d+\]$/, '');

/**
 * Who kept a span's thread off the CPUs when it missed its budget, across every fully observed miss, not only the worst.
 * For each over-budget instance with no unobserved time inside, takes the stretches where the span's thread was READY
 * and adds up which other threads ran on any CPU meanwhile. Misses that contain unobserved time are counted but skipped.
 */
export function missContention(model: TraceModel, span: string, baseline?: TraceModel): MissContention {
  const all = model.spans.filter((s) => s.name === span);
  if (!all.length) throw new QueryError(`no span named "${span}"; spans: ${[...new Set(model.spans.map((s) => s.name))].join(', ')}`);
  const budgetNs = model.budgets.get(span);
  if (budgetNs == null) throw new QueryError(`span "${span}" has no budget`);
  const victim = all[0].key;
  const vt = model.threads.get(victim);
  const over = all.filter((s) => s.duration > budgetNs);
  const clean = over.filter((s) => gapOverlap(model, s.start, s.end) === 0);
  const acc = new Map<string, { ns: number; misses: number }>();
  let readyNs = 0;
  for (const s of clean) {
    const seen = new Set<string>();
    for (const iv of vt?.intervals ?? []) {
      if (iv.end <= s.start) continue;
      if (iv.start >= s.end) break;
      if (iv.state !== 'READY') continue;
      const a = Math.max(iv.start, s.start);
      const b = Math.min(iv.end, s.end);
      readyNs += b - a;
      for (const w of whoRan(model, a, b, victim)) {
        const c = acc.get(w.key) ?? { ns: 0, misses: 0 };
        c.ns += w.ns;
        if (!seen.has(w.key)) { c.misses++; seen.add(w.key); }
        acc.set(w.key, c);
      }
    }
  }
  const names = baseline ? new Set([...baseline.threads.keys()].map((k) => bareLabel(baseline, k))) : null;
  const vprio = vt?.prio ?? null;
  const contenders = [...acc].sort((p, q) => q[1].ns - p[1].ns).map(([key, v]) => {
    const t = model.threads.get(key);
    const label = threadLabel(t);
    return {
      key, label, prio: t?.prio ?? null, ranNs: v.ns, misses: v.misses,
      atOrAbovePrio: vprio != null && t?.prio != null && t.prio >= vprio,
      inBaseline: names && t?.process ? names.has(bareLabel(model, key)) : null,
    };
  });
  return { span, thread: victim, prio: vprio, budgetNs, missesExamined: clean.length, missesWithGaps: over.length - clean.length, readyNs, contenders };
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
    // Across all fully observed misses, not only the worst: the threads that ran while the span's thread waited for a CPU.
    missContention: a.spans.filter((s) => s.budgetNs && s.violations > 0).map((s) => {
      const mc = missContention(ctx.model, s.name, ctx.baseline?.model);
      return { ...mc, contenders: mc.contenders.slice(0, 6) };
    }),
    baseline: ctx.baseline ? { trace: ctx.baseline.name, comparison: summarizeComparison(ctx) } : null,
  };
}

function summarizeComparison(ctx: QueryContext) {
  const c = compareAnalyses(ctx.baseline!.analysis, ctx.analysis);
  return { verdict: c.verdict, regressions: c.regressions.map((d) => ({ subject: d.subject, metric: d.metric, baseline: d.baseline, candidate: d.candidate, unit: d.unit })) };
}
