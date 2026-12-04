// The data behind the Story page ("Three runs, one deadline"): four real QNX 8.0 captures, reduced by the engine
// at build time (apps/web/scripts/story-data.ts). Pure helpers only, so the wording rules are unit-tested.

export type StoryRole = 'baseline' | 'regression' | 'rerun' | 'fix';

export interface StoryAhead {
  name: string;
  prio: number;
  /** No thread with this name in the first baseline. */
  isNew: boolean;
  /** Fully observed misses in which it ran while the victim waited for a CPU. */
  misses: number;
  ns: number;
}

export interface StoryRun {
  /** The trace's id in the library. */
  id: string;
  role: StoryRole;
  title: string;
  recorded: string;
  command: string;
  budgetNs: number;
  /** The control loop's period, a capture parameter (instant-demo -p, default 1000 µs). */
  periodNs: number;
  /** Length of the capture. */
  durationNs: number;
  /** Priority of the demo's load threads, when the run has them. */
  loadPrio: number | null;
  runs: number;
  misses: number;
  /** Misses with no unobserved time inside: the ones whose cause the trace can show. */
  observedMisses: number;
  /** Share of the trace with no event on any CPU (the VM was not running). 0..1. */
  unobservedShare: number;
  /** Total time the victim waited for a CPU inside its fully observed misses. */
  readyNs: number;
  /** p99 of the sensor server's wait for a CPU. */
  sensorWaitP99Ns: number;
  /** Threads of the victim's own program at or above its priority that ran while it waited, busiest first. */
  ahead: StoryAhead[];
  /** Threads of other programs (not the kernel) at or above its priority that ran while it waited. */
  othersAhead: StoryAhead[];
  victim: { name: string; prio: number };
  /** The critical instant (contention rule): how long the victim waited and how long the run took. */
  worst: { readyNs: number; durationNs: number };
  /** The priority map: the victim's program, one entry per thread name, plus other programs' threads that went ahead. */
  map: StoryBody[];
}

export interface StoryBody {
  name: string;
  prio: number;
  /** No thread with this name in the first baseline's copy of the program. */
  isNew: boolean;
  /** Ran at or above the victim's priority while it waited, in a fully observed miss. */
  ahead: boolean;
  victim: boolean;
  /** A thread of the victim's own program. */
  own: boolean;
}

export interface StoryGate {
  base: StoryRole;
  cand: StoryRole;
  verdict: 'pass' | 'fail';
  regressions: number;
}

export interface StoryData {
  version: 1;
  span: string;
  tolerance: number;
  runs: StoryRun[];
  gates: StoryGate[];
}

export type MetricKey = 'missRate' | 'readyNs' | 'sensorWaitP99Ns';

export const METRICS: { key: MetricKey; label: string; unit: 'pct' | 'ms' | 'us' }[] = [
  { key: 'missRate', label: 'Runs that missed the deadline', unit: 'pct' },
  { key: 'readyNs', label: 'Time control spent waiting for a free CPU, in the misses the trace fully saw', unit: 'ms' },
  { key: 'sensorWaitP99Ns', label: 'How long the sensor waited for a CPU (99 of 100 waits were shorter)', unit: 'us' },
];

export function metric(run: StoryRun, key: MetricKey): number {
  return key === 'missRate' ? run.misses / run.runs : run[key];
}

export function runOf(data: StoryData, role: StoryRole): StoryRun {
  const r = data.runs.find((x) => x.role === role);
  if (!r) throw new Error(`story data has no ${role} run`);
  return r;
}

/** The spread between the runs of unchanged code: the noise a single run can show without any change. */
export function noiseBand(data: StoryData, key: MetricKey): [number, number] {
  const v = data.runs.filter((r) => r.role === 'baseline' || r.role === 'rerun').map((r) => metric(r, key));
  return [Math.min(...v), Math.max(...v)];
}

export type Placement = 'below' | 'inside' | 'above';
export function placement(value: number, [lo, hi]: [number, number]): Placement {
  return value < lo ? 'below' : value > hi ? 'above' : 'inside';
}

export function fmtMetric(value: number, unit: 'pct' | 'ms' | 'us'): string {
  if (unit === 'pct') return `${(Math.round(value * 1000) / 10).toFixed(1)} %`;
  if (unit === 'ms') return `${(value / 1e6).toFixed(1)} ms`;
  return `${Math.round(value / 1e3).toLocaleString('en-US')} µs`;
}

/** "about 7 in 100": the share as a whole number of runs per hundred, for an icon array. */
export const perHundred = (run: StoryRun) => Math.round((100 * run.misses) / run.runs);

/** One honest sentence about where a run lands against the noise band on every metric. */
export function landing(data: StoryData, role: StoryRole): { above: MetricKey[]; inside: MetricKey[]; below: MetricKey[] } {
  const out = { above: [] as MetricKey[], inside: [] as MetricKey[], below: [] as MetricKey[] };
  for (const m of METRICS) out[placement(metric(runOf(data, role), m.key), noiseBand(data, m.key))].push(m.key);
  return out;
}

const countWord = (n: number, of: number) => (n === of ? (of === 2 ? 'both' : `all ${of}`) : `${n} of ${of}`);

export function landingSentence(data: StoryData, role: 'regression' | 'fix'): string {
  const l = landing(data, role);
  const n = METRICS.length;
  const name = role === 'regression' ? 'The regression' : 'The fix';
  if (l.above.length === n) return `${name} lands above the band on ${countWord(n, n)} measures.`;
  const good = l.inside.length + l.below.length;
  if (good === n) return `${name} lands inside or below the band on ${countWord(n, n)} measures.`;
  const bad = METRICS.filter((m) => l.above.includes(m.key)).map((m) => SHORT[m.key]);
  return `${name} lands inside or below the band on ${countWord(good, n)} measures; ${bad.join(' and ')} ${bad.length === 1 ? 'is' : 'are'} still above it.`;
}

export const SHORT: Record<MetricKey, string> = {
  missRate: 'the miss rate',
  readyNs: "control's waiting time",
  sensorWaitP99Ns: "the sensor's wait",
};

/** The before/after priority maps share one scale, so the control loop's ring sits at the same radius in every map
 *  and a thread that moved below it visibly moves outward. Radius = rank among every priority shown (layout only). */
export const MINI = { r0: 30, r1: 100, labelAngle: 210 };

export function miniRings(runs: StoryRun[]): { prio: number; r: number }[] {
  const ps = [...new Set(runs.flatMap((r) => r.map.map((b) => b.prio)))].sort((p, q) => q - p);
  return ps.map((prio, i) => ({ prio, r: ps.length === 1 ? (MINI.r0 + MINI.r1) / 2 : MINI.r0 + ((MINI.r1 - MINI.r0) * i) / (ps.length - 1) }));
}

/** One angle per thread name, the same in every map: the victim at 9 o'clock, the rest clockwise in the order they
 *  first appear, ending at 5 o'clock so the ring labels at 7 o'clock stay clear. */
export function miniAngles(runs: StoryRun[]): Map<string, number> {
  const names: string[] = [];
  const victim = runs[0]?.map.find((b) => b.victim)?.name;
  if (victim) names.push(victim);
  for (const r of runs) for (const b of r.map) if (!names.includes(b.name)) names.push(b.name);
  const step = names.length > 1 ? 240 / (names.length - 1) : 0;
  return new Map(names.map((n, i) => [n, (270 + i * step) % 360]));
}
