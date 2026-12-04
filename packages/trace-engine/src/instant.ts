// The critical instant of a probe span: one instance chosen by a printed rule, plus everything the Orrery draws.
// Pure: every number comes from the model. Liu & Layland's critical instant is when every higher-priority task
// is released at once; in a trace, we look for the miss in which the most application threads at or above the
// victim's priority ran while it waited for a CPU.
import type { SpanInstance, ThreadInfo, TraceModel } from './types.ts';
import { gapOverlap, threadLabel, whoRan } from './model.ts';
import { QueryError } from './query.ts';

export type InstantPick = 'contention' | 'longest' | { at: number };
export type InstantRule = 'contention' | 'longest' | 'at' | 'ready-latency';
/** [start, end, state, cpu]; times in ns relative to instance.start. */
export type InstantInterval = [number, number, string, number];
export interface InstantThread {
  key: string;
  label: string;
  prio: number | null;
  idle: boolean;
  /** A thread of procnto (pid 1 on QNX): drawn, but not counted by the selection rule. */
  kernel: boolean;
  /** false = no thread with this process/name in the baseline; null = no baseline or unnamed process. */
  inBaseline: boolean | null;
  iv: InstantInterval[];
}
export interface InstantScene {
  version: 1;
  trace: { start: number; durationNs: number; cpus: number };
  /** name and budgetNs are null for the ready-latency fallback. */
  span: { name: string | null; victim: string; label: string; prio: number | null; budgetNs: number | null };
  /** Absolute ns. */
  instance: { start: number; durationNs: number };
  pick: { rule: InstantRule; count: number; text: string };
  /** Relative to instance.start: [-pad, durationNs + pad]. */
  windowNs: [number, number];
  threads: InstantThread[];
  /** ns each thread ran (any CPU, idle included) while the victim was READY inside the instance; largest first. */
  ledger: { key: string; ns: number }[];
  readyNs: number;
  /** ns of the instance with no events on any CPU (0 for every rule except 'at'). */
  unobservedNs: number;
  /** Every instance of the span: [start µs from trace start, duration µs]. Empty for the fallback. */
  sky: [number, number][];
  /** Unobserved stretches: [start µs, end µs] from trace start. */
  gaps: [number, number][];
  totals: { instances: number; misses: number; observedMisses: number; sameContenders: number };
}
export interface InstantOptions {
  span?: string;
  pick?: InstantPick;
  baseline?: TraceModel;
}

const isKernel = (t: ThreadInfo) => t.pid === 1;
const bare = (t: ThreadInfo) => threadLabel(t).replace(/\s*\[\d+:\d+\]$/, '');
const shortName = (t: ThreadInfo) => bare(t).split('/').pop()!;

/** The URL form of a pick: "longest", "at:<absolute ns>", anything else is the contention rule. */
export function parsePick(s: string | null | undefined): InstantPick {
  if (s === 'longest') return 'longest';
  // A plain decimal time only: Number() would also take " 5", "0x10" or "1e3", which no link of ours writes.
  const m = s ? /^at:(-?\d+(?:\.\d+)?)$/.exec(s) : null;
  if (m) return { at: Number(m[1]) };
  return 'contention';
}

function readyPieces(t: ThreadInfo, a: number, b: number): [number, number][] {
  const out: [number, number][] = [];
  for (const iv of t.intervals) {
    if (iv.end <= a) continue;
    if (iv.start >= b) break;
    if (iv.state === 'READY') out.push([Math.max(iv.start, a), Math.min(iv.end, b)]);
  }
  return out;
}

/** ns each thread ran (idle included) while vt was READY in [a, b], and the total READY ns. */
function contention(model: TraceModel, vt: ThreadInfo, a: number, b: number) {
  const ns = new Map<string, number>();
  let ready = 0;
  for (const [p, q] of readyPieces(vt, a, b)) {
    ready += q - p;
    for (const w of whoRan(model, p, q, vt.key, true)) ns.set(w.key, (ns.get(w.key) ?? 0) + w.ns);
  }
  return { ns, ready };
}

/** Non-idle, non-kernel threads at or above the victim's priority, sorted by key. */
function appContenders(model: TraceModel, keys: Iterable<string>, vprio: number | null): string[] {
  if (vprio == null) return [];
  return [...keys]
    .filter((k) => {
      const t = model.threads.get(k);
      return !!t && !t.idle && !isKernel(t) && t.prio != null && t.prio >= vprio;
    })
    .sort();
}

/** The budgeted span with the most fully observed misses, then the most misses (ties: name order), or null. */
function defaultSpan(model: TraceModel): string | null {
  let best: { name: string; obs: number; n: number } | null = null;
  for (const [name, budget] of model.budgets) {
    const over = model.spans.filter((s) => s.name === name && s.duration > budget);
    const n = over.length;
    if (!n) continue;
    const obs = over.filter((s) => gapOverlap(model, s.start, s.end) === 0).length;
    if (!best || obs > best.obs || (obs === best.obs && (n > best.n || (n === best.n && name < best.name)))) best = { name, obs, n };
  }
  return best?.name ?? null;
}

const ms = (ns: number) => (ns / 1e6).toLocaleString('en-US', { maximumFractionDigits: 3 });
/** ns from time t to the nearest edge of run s (0 when t is inside it). */
const edge = (s: SpanInstance, t: number) => (t < s.start ? s.start - t : t >= s.end ? t - s.end : 0);

export function criticalInstant(model: TraceModel, opts: InstantOptions = {}): InstantScene | null {
  const pick = opts.pick ?? 'contention';
  const names = [...new Set(model.spans.map((s) => s.name))];
  if (opts.span && !names.includes(opts.span)) throw new QueryError(`no span named "${opts.span}"; spans: ${names.join(', ') || 'none'}`);
  const at = typeof pick === 'object' ? pick.at : null;
  // With no span named and no miss to show, a chosen time picks the span that has a run there.
  const spanName = opts.span ?? defaultSpan(model) ?? (at != null ? model.spans.find((s) => s.start <= at && at < s.end)?.name ?? null : null);
  const all = spanName ? model.spans.filter((s) => s.name === spanName) : [];
  const budget = spanName ? model.budgets.get(spanName) ?? null : null;
  const over = budget == null ? [] : all.filter((s) => s.duration > budget);
  const observed = over.filter((s) => gapOverlap(model, s.start, s.end) === 0);

  let inst: SpanInstance | null = null;
  let rule: InstantRule = 'contention';
  let count = 0;
  let text = '';
  let sameContenders = 0;

  if (at != null && all.length) {
    rule = 'at';
    inst = all.reduce((p, q) => (edge(q, at) < edge(p, at) ? q : p));
    const d = edge(inst, at);
    text = !d
      ? `The instance of ${spanName} at the chosen time.`
      : `No run of ${spanName} contains the chosen time; this is the nearest, which ${at < inst.start ? `starts ${ms(d)} ms after it` : `ended ${ms(d)} ms before it`}.`;
  } else if (all.length && !observed.length && (opts.span || pick === 'longest')) {
    // A named span with no fully observed miss keeps its span and its sky: its longest fully observed run.
    const pool = all.filter((s) => gapOverlap(model, s.start, s.end) === 0);
    rule = 'longest';
    inst = (pool.length ? pool : all).reduce((p, q) => (q.duration > p.duration ? q : p));
    text =
      budget == null
        ? `${spanName} has no budget; this is its longest fully observed run.`
        : `No run of ${spanName} missed its ${(budget / 1000).toLocaleString('en-US')} µs budget in fully observed time; this is its longest fully observed run.`;
  } else if (observed.length) {
    const vt = model.threads.get(observed[0].key)!;
    if (pick === 'longest') {
      rule = 'longest';
      inst = observed.reduce((p, q) => (q.duration > p.duration ? q : p));
      text = `The longest of ${observed.length} fully observed misses.`;
    } else {
      const scored = observed.map((s) => {
        const c = contention(model, vt, s.start, s.end);
        return { s, app: appContenders(model, c.ns.keys(), vt.prio), ready: c.ready };
      });
      scored.sort((p, q) => q.app.length - p.app.length || q.ready - p.ready || p.s.start - q.s.start);
      const top = scored[0];
      inst = top.s;
      count = top.app.length;
      sameContenders = count ? scored.filter((r) => top.app.every((k) => r.app.includes(k))).length : 0;
      const short = top.app.map((k) => shortName(model.threads.get(k)!));
      // Two threads of one process share a name: add the thread id so the list names each one.
      const who = top.app.map((k, i) => (short.filter((n) => n === short[i]).length > 1 ? `${short[i]} ${model.threads.get(k)!.tid}` : short[i])).sort().join(', ');
      text = count
        ? `The fully observed miss in which the most application threads at or above ${shortName(vt)}'s priority ran while it waited for a CPU: ${count} (${who}). ${sameContenders} of ${observed.length} fully observed misses had all of them.`
        : `No application thread at or above ${shortName(vt)}'s priority ran while it waited for a CPU in any of the ${observed.length} fully observed misses; this is the one with the longest wait.`;
    }
  }

  let victim: ThreadInfo;
  let start: number;
  let duration: number;
  if (inst) {
    victim = model.threads.get(inst.key)!;
    start = inst.start;
    duration = inst.duration;
  } else {
    // Fallback: the longest fully observed READY wait of the highest-priority thread that waited.
    const cands = [...model.threads.values()]
      .filter((t) => !t.idle && !isKernel(t))
      .sort((p, q) => (q.prio ?? -1) - (p.prio ?? -1) || p.key.localeCompare(q.key));
    let found: { t: ThreadInfo; s: number; e: number } | null = null;
    for (const t of cands) {
      for (const iv of t.intervals) {
        if (iv.state !== 'READY' || gapOverlap(model, iv.start, iv.end) > 0) continue;
        if (!found || iv.end - iv.start > found.e - found.s) found = { t, s: iv.start, e: iv.end };
      }
      if (found) break;
    }
    if (!found) return null;
    victim = found.t;
    start = found.s;
    duration = found.e - found.s;
    rule = 'ready-latency';
    count = 0;
    text = `${at != null ? 'No probe span has a run at the chosen time, so the time was not used. ' : ''}No span with a budget missed it in fully observed time, so this shows the longest wait for a CPU of the highest-priority thread that waited: ${shortName(victim)}.`;
  }

  const unobserved = Math.round(gapOverlap(model, start, start + duration));
  if (unobserved > 0) text += ` ${(unobserved / 1000).toLocaleString('en-US', { maximumFractionDigits: 1 })} µs of it had no events on any CPU, so the trace cannot say who ran then.`;
  const pad = rule === 'ready-latency' ? Math.max(150_000, (5_000_000 - duration) / 2) : Math.max(150_000, duration * 0.08);
  const from = start - pad;
  const to = start + duration + pad;
  const c = contention(model, victim, start, start + duration);
  const baseNames = opts.baseline ? new Set([...opts.baseline.threads.values()].map(bare)) : null;
  const threads: InstantThread[] = [];
  for (const t of model.threads.values()) {
    const iv: InstantInterval[] = [];
    for (const i of t.intervals) {
      if (i.end <= from) continue;
      if (i.start >= to) break;
      iv.push([Math.round(Math.max(i.start, from) - start), Math.round(Math.min(i.end, to) - start), i.state, i.cpu]);
    }
    if (t.key !== victim.key && !iv.some((x) => x[2] === 'RUNNING')) continue;
    threads.push({
      key: t.key,
      label: threadLabel(t),
      prio: t.prio,
      idle: t.idle,
      kernel: isKernel(t),
      inBaseline: baseNames && t.process ? baseNames.has(bare(t)) : null,
      iv,
    });
  }
  threads.sort((p, q) => (q.prio ?? -1) - (p.prio ?? -1) || p.key.localeCompare(q.key));
  const us = (ns: number) => Math.round(ns / 1000);
  // Sky durations round up, so a run the engine counts over budget (duration > budget) is drawn over it too:
  // 400.4 µs rounded to 400 would read as on budget.

  return {
    version: 1,
    trace: { start: model.start, durationNs: model.duration, cpus: model.cpuCount },
    span: { name: inst ? spanName : null, victim: victim.key, label: threadLabel(victim), prio: victim.prio, budgetNs: inst ? budget : null },
    instance: { start, durationNs: duration },
    pick: { rule, count, text },
    windowNs: [Math.round(-pad), Math.round(duration + pad)],
    threads,
    ledger: [...c.ns].map(([key, ns]) => ({ key, ns: Math.round(ns) })).sort((p, q) => q.ns - p.ns),
    readyNs: Math.round(c.ready),
    unobservedNs: unobserved,
    sky: inst ? all.map((s) => [us(s.start - model.start), Math.ceil(s.duration / 1000)] as [number, number]) : [],
    gaps: model.gaps.map((g) => [us(g.start - model.start), us(g.end - model.start)] as [number, number]),
    totals: { instances: all.length, misses: over.length, observedMisses: observed.length, sameContenders },
  };
}
