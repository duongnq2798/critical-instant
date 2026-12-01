import { fmtNs } from './stats.ts';
import type { Analysis, IpcPair } from './types.ts';

export interface MetricDelta {
  subject: string;
  metric: string;
  baseline: number;
  candidate: number;
  delta: number;
  ratio: number | null;
  unit: 'ns' | '%' | 'count' | 'ratio';
  regression: boolean;
  improvement: boolean;
}

export interface Comparison {
  verdict: 'pass' | 'fail';
  regressions: MetricDelta[];
  improvements: MetricDelta[];
  deltas: MetricDelta[];
  newFindings: string[];
  resolvedFindings: string[];
  healthScore: { baseline: number; candidate: number };
  summary: string;
}

export interface CompareOptions {
  /** Relative increase that counts as regression (default 0.2 = +20%). */
  tolerance?: number;
  /** Ignore latency changes smaller than this absolute amount (ns). Default 20 µs. */
  minAbsNs?: number;
}

/** Threads are matched across runs by process/thread label (pids change between boots). */
const MIN_IPC_SAMPLES = 20;

function stableThreadId(label: string): string {
  return label.replace(/\s*\[\d+:(\d+)\]$/, ' #$1');
}

export function compareAnalyses(base: Analysis, cand: Analysis, opts: CompareOptions = {}): Comparison {
  const tol = opts.tolerance ?? 0.2;
  const minAbs = opts.minAbsNs ?? 20_000;
  const deltas: MetricDelta[] = [];

  const push = (subject: string, metric: string, b: number, c: number, unit: MetricDelta['unit'], higherIsWorse = true, minAbsUnit = unit === 'ns' ? minAbs : unit === '%' ? 2 : 0) => {
    const delta = c - b;
    const ratio = b !== 0 ? c / b : null;
    const worse = higherIsWorse ? delta : -delta;
    const rel = b !== 0 ? Math.abs(delta) / Math.abs(b) : delta !== 0 ? Infinity : 0;
    const significant = Math.abs(delta) > minAbsUnit && rel > tol;
    deltas.push({ subject, metric, baseline: b, candidate: c, delta, ratio, unit, regression: significant && worse > 0, improvement: significant && worse < 0 });
  };

  // spans (the strongest signal: explicit, named timing budgets)
  const bSpans = new Map(base.spans.map((s) => [s.name, s]));
  for (const cs of cand.spans) {
    const bs = bSpans.get(cs.name);
    if (!bs) continue;
    push(`span ${cs.name}`, 'p50', bs.stats.p50, cs.stats.p50, 'ns');
    push(`span ${cs.name}`, 'p99', bs.stats.p99, cs.stats.p99, 'ns');
    push(`span ${cs.name}`, 'max', bs.stats.max, cs.stats.max, 'ns');
    if (cs.budgetNs) push(`span ${cs.name}`, 'budget violation rate', bs.violationRate * 100, cs.violationRate * 100, '%', true, 0.5);
  }

  const bThreads = new Map(base.threads.filter((t) => !t.idle).map((t) => [stableThreadId(t.label), t]));
  for (const ct of cand.threads) {
    if (ct.idle) continue;
    const id = stableThreadId(ct.label);
    const bt = bThreads.get(id);
    if (!bt) continue;
    if (bt.readyLatency.count >= 3 && ct.readyLatency.count >= 3) {
      push(id, 'ready latency p99', bt.readyLatency.p99, ct.readyLatency.p99, 'ns');
      push(id, 'ready latency max', bt.readyLatency.max, ct.readyLatency.max, 'ns');
    }
    push(id, 'CPU', bt.cpuPct, ct.cpuPct, '%', true, 2);
  }

  // message passing: per client -> server pair, matched by stable thread names (pids differ between runs)
  // Servers are often pool threads whose tids differ between runs, so a server is matched by its
  // thread name; when several pool threads share it, the busiest pair stands for the server.
  const serverId = (label: string) => label.replace(/\s*\[\d+:\d+\]$/, '');
  const pairId = (p: IpcPair) => `${stableThreadId(p.clientLabel)} -> ${serverId(p.serverLabel)}`;
  const byId = (list: IpcPair[]) => {
    const m = new Map<string, IpcPair>();
    for (const p of list) {
      const prev = m.get(pairId(p));
      if (!prev || p.roundTrip.count > prev.roundTrip.count) m.set(pairId(p), p);
    }
    return m;
  };
  const bPairs = byId(base.ipc ?? []);
  for (const cp of byId(cand.ipc ?? []).values()) {
    const bp = bPairs.get(pairId(cp));
    // a p99 over a handful of exchanges is just their max; compare only pairs with enough samples
    if (!bp || bp.roundTrip.count < MIN_IPC_SAMPLES || cp.roundTrip.count < MIN_IPC_SAMPLES) continue;
    push(`ipc ${pairId(cp)}`, 'roundTrip p99', bp.roundTrip.p99, cp.roundTrip.p99, 'ns');
  }

  for (const cc of cand.cpus) {
    const bc = base.cpus.find((c) => c.cpu === cc.cpu);
    if (bc) push(`CPU ${cc.cpu}`, 'utilization', bc.busyPct, cc.busyPct, '%', true, 5);
  }

  // Match findings across runs by rule + subject with numbers stripped; report the real titles.
  const keyed = (a: Analysis) => new Map(a.findings.filter((f) => f.severity !== 'info').map((f) => [`${f.rule}|${f.title.replace(/[\d.]+\s?(µs|ms|ns|s|%|×)?/g, '#').replace(/\[[^\]]*\]/g, '')}`, f.title]));
  const br = keyed(base);
  const cr = keyed(cand);
  const newFindings = [...cr].filter(([k]) => !br.has(k)).map(([, t]) => t);
  const resolvedFindings = [...br].filter(([k]) => !cr.has(k)).map(([, t]) => t);

  const regressions = deltas.filter((d) => d.regression);
  const improvements = deltas.filter((d) => d.improvement);
  const verdict = regressions.length > 0 || cand.findings.some((f) => f.severity === 'critical' && !base.findings.some((b) => b.rule === f.rule && b.severity === 'critical')) ? 'fail' : 'pass';

  const fmt = (d: MetricDelta) => (d.unit === 'ns' ? `${fmtNs(d.baseline)} → ${fmtNs(d.candidate)}` : `${d.baseline.toFixed(1)} → ${d.candidate.toFixed(1)}${d.unit === '%' ? '%' : ''}`);
  const summary =
    verdict === 'pass'
      ? `No regressions beyond ${(tol * 100).toFixed(0)}% tolerance. ${improvements.length} improvement(s).`
      : `${regressions.length} regression(s): ${regressions
          .slice(0, 3)
          .map((d) => `${d.subject} ${d.metric} ${fmt(d)}`)
          .join('; ')}${regressions.length > 3 ? '; …' : ''}`;

  return { verdict, regressions, improvements, deltas, newFindings, resolvedFindings, healthScore: { baseline: base.healthScore, candidate: cand.healthScore }, summary };
}
