import { fmtNs } from './stats.ts';
import type { Analysis, IpcChain, IpcPair, Stats } from './types.ts';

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

/** One hop of a multi-hop message chain, baseline vs candidate (fully observed round trips). */
export interface ChainHopDelta {
  /** "client -> server" with stable names. */
  hop: string;
  baseline: Stats | null;
  candidate: Stats | null;
  /** p99 change, only when both sides have enough samples; null otherwise. */
  delta: MetricDelta | null;
}

/** A multi-hop chain matched across runs by stable thread names. */
export interface ChainDelta {
  chain: string;
  status: 'matched' | 'new' | 'gone';
  baselineCount: number;
  candidateCount: number;
  hops: ChainHopDelta[];
}

export interface Comparison {
  verdict: 'pass' | 'fail';
  regressions: MetricDelta[];
  improvements: MetricDelta[];
  deltas: MetricDelta[];
  newFindings: string[];
  resolvedFindings: string[];
  /** Multi-hop message chains. Their hop changes count toward the verdict only with gateChains. */
  chains: ChainDelta[];
  chainsGated: boolean;
  healthScore: { baseline: number; candidate: number };
  summary: string;
}

export interface CompareOptions {
  /** Relative increase that counts as regression (default 0.2 = +20%). */
  tolerance?: number;
  /** Ignore latency changes smaller than this absolute amount (ns). Default 20 µs. */
  minAbsNs?: number;
  /**
   * Count a multi-hop chain hop whose round-trip p99 got worse as a regression. Off by default:
   * chains on a few-second capture often have only a handful of exchanges per hop.
   */
  gateChains?: boolean;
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

  const mk = (subject: string, metric: string, b: number, c: number, unit: MetricDelta['unit'], higherIsWorse = true, minAbsUnit = unit === 'ns' ? minAbs : unit === '%' ? 2 : 0): MetricDelta => {
    const delta = c - b;
    const ratio = b !== 0 ? c / b : null;
    const worse = higherIsWorse ? delta : -delta;
    const rel = b !== 0 ? Math.abs(delta) / Math.abs(b) : delta !== 0 ? Infinity : 0;
    const significant = Math.abs(delta) > minAbsUnit && rel > tol;
    return { subject, metric, baseline: b, candidate: c, delta, ratio, unit, regression: significant && worse > 0, improvement: significant && worse < 0 };
  };
  const push = (...a: Parameters<typeof mk>) => {
    deltas.push(mk(...a));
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

  // multi-hop chains: the outermost client keeps its thread number, servers are matched by name
  const chains = compareChains(base.ipcChains ?? [], cand.ipcChains ?? [], (hop, b, c) => mk(`chain hop ${hop}`, 'roundTrip p99', b.p99, c.p99, 'ns'));
  if (opts.gateChains) for (const ch of chains) for (const h of ch.hops) if (h.delta) deltas.push(h.delta);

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

  return { verdict, regressions, improvements, deltas, newFindings, resolvedFindings, chains, chainsGated: !!opts.gateChains, healthScore: { baseline: base.healthScore, candidate: cand.healthScore }, summary };
}

/** Unnamed processes ("pid 708636 [708636:1]") get a new pid every boot; match them by thread number. */
function chainClientId(label: string): string {
  return label.replace(/^pid \d+\s*\[\d+:(\d+)\]$/, 'unnamed process #$1').replace(/\s*\[\d+:(\d+)\]$/, ' #$1');
}
const chainServerId = (label: string) => label.replace(/\s*\[\d+:\d+\]$/, '');
const chainKey = (c: IpcChain) => [chainClientId(c.labels[0]), ...c.labels.slice(1).map(chainServerId)];

function compareChains(base: IpcChain[], cand: IpcChain[], delta: (hop: string, b: Stats, c: Stats) => MetricDelta): ChainDelta[] {
  // several pool threads can serve one hop; the busiest chain stands for the path, as for pairs
  const byKey = (list: IpcChain[]) => {
    const m = new Map<string, { key: string[]; chain: IpcChain }>();
    for (const c of list) {
      const key = chainKey(c);
      const id = key.join(' -> ');
      const prev = m.get(id);
      if (!prev || c.count > prev.chain.count) m.set(id, { key, chain: c });
    }
    return m;
  };
  const b = byKey(base);
  const c = byKey(cand);
  const out: ChainDelta[] = [];
  for (const id of new Set([...c.keys(), ...b.keys()])) {
    const bc = b.get(id);
    const cc = c.get(id);
    const key = (cc ?? bc)!.key;
    const hops: ChainHopDelta[] = key.slice(0, -1).map((from, i) => {
      const hop = `${from} -> ${key[i + 1]}`;
      const bs = bc?.chain.hops[i] ?? null;
      const cs = cc?.chain.hops[i] ?? null;
      const enough = bs && cs && bs.count >= MIN_IPC_SAMPLES && cs.count >= MIN_IPC_SAMPLES;
      return { hop, baseline: bs, candidate: cs, delta: enough ? delta(hop, bs, cs) : null };
    });
    out.push({ chain: id, status: bc && cc ? 'matched' : cc ? 'new' : 'gone', baselineCount: bc?.chain.count ?? 0, candidateCount: cc?.chain.count ?? 0, hops });
  }
  return out;
}
