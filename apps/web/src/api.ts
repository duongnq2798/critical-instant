// Typed client for the Critical Instant API. Types mirror packages/trace-engine/src/types.ts.
export type { InstantScene, InstantThread } from '../../../packages/trace-engine/src/instant.ts';
import type { InstantScene } from '../../../packages/trace-engine/src/instant.ts';
export type Provenance = 'synthetic' | 'imported' | 'live';
export type Severity = 'critical' | 'warning' | 'info';

export interface Stats { count: number; min: number; max: number; mean: number; p50: number; p95: number; p99: number; total: number }
export interface Evidence { label: string; start: number; end?: number; cpu?: number; thread?: string; value?: string; seq?: number }
export interface Finding {
  id: string; rule: string; severity: Severity; title: string; summary: string; subjects: string[];
  evidence: Evidence[]; confidence: number; confidenceRationale: string; nextSteps: string[]; metrics: Record<string, number | string>;
}
export interface ThreadMetrics { key: string; label: string; pid: number; tid: number; prio: number | null; idle: boolean; runNs: number; cpuPct: number; readyNs: number; blockedNs: Record<string, number>; switchesIn: number; readyLatency: Stats }
export interface SpanMetrics { name: string; thread: string; stats: Stats; budgetNs: number | null; violations: number; violationRate: number; periodJitter: Stats | null }
export interface IpcPair { client: string; server: string; clientLabel: string; serverLabel: string; count: number; errors: number; roundTrip: Stats; queue: Stats }
export interface IpcChain { path: string[]; labels: string[]; count: number; hops: Stats[]; nestedShare: number | null }
export interface CpuMetrics { cpu: number; busyPct: number; peakWindowPct: number; peakWindowStart: number; switches: number }
export interface Analysis {
  meta: { provenance: Provenance; note: string | null; sysname: string | null; cpuCount: number; durationNs: number; eventCount: number; threadCount: number; cyclesPerSec: number | null; silentNs: number };
  threads: ThreadMetrics[]; cpus: CpuMetrics[]; spans: SpanMetrics[];
  interrupts: { vector: string; count: number; ratePerSec: number; duration: Stats }[];
  kernelCalls: { call: string; count: number; duration: Stats }[];
  /** Client -> server message-passing pairs from COMM events. Absent in analyses stored by older versions. */
  ipc?: IpcPair[];
  /** Multi-hop chains (client -> server -> its server ...). Absent in analyses stored by older versions. */
  ipcChains?: IpcChain[];
  findings: Finding[];
  diagnostics: { level: string; code: string; message: string; line?: number }[];
  assumptions: string[];
  healthScore: number;
}
export interface TraceSummary {
  id: string; name: string; provenance: Provenance; createdAt: string; bytes: number; durationNs: number; eventCount: number;
  cpuCount: number; threadCount: number; healthScore: number; silentNs: number; findings: { critical: number; warning: number; info: number };
}
export interface TimelineData {
  start: number; end: number;
  lanes: { key: string; label: string; prio: number | null; idle: boolean; segs: [number, number, string, number][] }[];
  cpus: { cpu: number; segs: [number, number, string][] }[];
  interrupts: [number, number, number, string][];
  spans: { name: string; key: string; start: number; end: number }[];
  /** Unobserved stretches (no events on any CPU) inside the window. */
  gaps: [number, number][];
  /** Message exchanges paired from COMM events: [send, receive, reply, client, server] (null = not in the trace). Absent from older servers. */
  messages?: [number, number | null, number | null, string, string | null][];
}
export interface SpanInstances { start: number; end: number; groups: { name: string; thread: string; budgetNs: number | null; items: [number, number][] }[]; gaps: [number, number][] }
export interface MetricDelta { subject: string; metric: string; baseline: number; candidate: number; delta: number; ratio: number | null; unit: 'ns' | '%' | 'count' | 'ratio'; regression: boolean; improvement: boolean }
export interface Comparison { verdict: 'pass' | 'fail'; regressions: MetricDelta[]; improvements: MetricDelta[]; deltas: MetricDelta[]; newFindings: string[]; resolvedFindings: string[]; chains?: ChainDelta[]; chainsGated?: boolean; healthScore: { baseline: number; candidate: number }; summary: string }
export interface ChainHopDelta { hop: string; baseline: Stats | null; candidate: Stats | null; delta: MetricDelta | null }
export interface ChainDelta { chain: string; status: 'matched' | 'new' | 'gone'; baselineCount: number; candidateCount: number; hops: ChainHopDelta[] }

export class ApiError extends Error {
  code: string;
  status: number;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, init);
  } catch {
    throw new ApiError(0, 'offline', 'Cannot reach the Critical Instant API. Start it with `pnpm api` (or `instant serve`).');
  }
  if (!res.ok) {
    let code = 'http-' + res.status;
    let message = res.statusText;
    try {
      const j = await res.json();
      code = j.error?.code ?? code;
      message = j.error?.message ?? message;
    } catch { /* non-JSON */ }
    throw new ApiError(res.status, code, message);
  }
  const ct = res.headers.get('content-type') ?? '';
  return (ct.includes('json') ? res.json() : res.text()) as Promise<T>;
}

/** `readOnly`: the hosted server copy. `mode: 'browser'`: the in-browser build, where the engine runs in a worker. */
export interface Health { ok: boolean; version: string; readOnly: boolean; auth: boolean; mode?: 'server' | 'browser' }

const http = {
  health: () => req<Health>('/api/health'),
  traces: () => req<{ items: TraceSummary[] }>('/api/traces').then((r) => r.items),
  trace: (id: string) => req<TraceSummary & { analysis: Analysis }>(`/api/traces/${encodeURIComponent(id)}`),
  timeline: (id: string, from: number, to: number) => req<TimelineData>(`/api/traces/${encodeURIComponent(id)}/timeline?from=${from}&to=${to}`),
  spans: (id: string) => req<SpanInstances>(`/api/traces/${encodeURIComponent(id)}/spans`),
  report: (id: string) => req<string>(`/api/traces/${encodeURIComponent(id)}/report.md`),
  compare: (base: string, candidate: string) => req<{ base: TraceSummary; candidate: TraceSummary; comparison: Comparison }>(`/api/compare?base=${encodeURIComponent(base)}&candidate=${encodeURIComponent(candidate)}`),
  /** instant: whether the trace has a critical instant (in-browser build only); onProgress hears the engine stages there. */
  upload: (name: string, body: Blob | string, _onProgress?: (stage: string) => void) => req<TraceSummary & { instant?: boolean }>(`/api/traces?name=${encodeURIComponent(name)}`, { method: 'POST', body }),
  remove: (id: string) => req<{ deleted: string }>(`/api/traces/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  window: (id: string, from: number, to: number) => req<WindowStats>(`/api/traces/${encodeURIComponent(id)}/window?from=${Math.round(from)}&to=${Math.round(to)}`),
  /** The critical instant of a trace (null when no thread ever waited for a CPU). pick: contention | longest | at:<ns>. */
  instant: (id: string, o: { span?: string; pick?: string; base?: string } = {}) => {
    const p = new URLSearchParams();
    if (o.span) p.set('span', o.span);
    if (o.pick) p.set('pick', o.pick);
    if (o.base) p.set('base', o.base);
    const qs = p.toString();
    return req<InstantScene | null>(`/api/traces/${encodeURIComponent(id)}/instant${qs ? `?${qs}` : ''}`);
  },
  investigations: () => req<{ items: RunSummary[] }>('/api/investigations').then((r) => r.items),
  investigation: (id: string) => req<InvestigationRun>(`/api/investigations/${encodeURIComponent(id)}`),
  investigate: (id: string, baseline?: string) =>
    req<InvestigationRun>(`/api/traces/${encodeURIComponent(id)}/investigate${baseline ? `?baseline=${encodeURIComponent(baseline)}` : ''}`, { method: 'POST', headers: { 'x-instant-client': 'web' } }),
};

/** In-browser build (VITE_STATIC=1): the same calls, answered by the engine in a Web Worker (src/browser/). */
const STATIC = import.meta.env.VITE_STATIC === '1';
async function local<T>(op: string, ...args: unknown[]): Promise<T> {
  const { call } = await import('./browser/client.ts');
  return call<T>(op, ...args);
}
const inBrowser: typeof http = {
  health: () => local('health'),
  traces: () => local<{ items: TraceSummary[] }>('traces').then((r) => r.items),
  trace: (id) => local('trace', id),
  timeline: (id, from, to) => local('timeline', id, from, to),
  spans: (id) => local('spans', id),
  report: (id) => local('report', id),
  compare: (base, candidate) => local('compare', base, candidate),
  upload: async (name, body, onProgress) => {
    const { callWithProgress } = await import('./browser/client.ts');
    return callWithProgress('upload', onProgress ?? (() => {}), name, typeof body === 'string' ? new Blob([body]) : body);
  },
  remove: (id) => local('remove', id),
  window: (id, from, to) => local('window', id, from, to),
  instant: (id, o = {}) => local('instant', id, o.span, o.pick, o.base),
  investigations: () => local<{ items: RunSummary[] }>('investigations').then((r) => r.items),
  investigation: (id) => local('investigation', id),
  investigate: () => local('investigate'),
};
export const api = STATIC ? inBrowser : http;

/** Per-thread state time, CPU occupancy and unobserved time in [from, to]; computed by the engine (query.ts). */
export interface WindowStats {
  from: number; to: number; durationNs: number; unobservedNs: number;
  threads: { key: string; label: string; prio: number | null; runNs: number; readyNs: number; ipcNs: number; otherNs: number }[];
  cpus: { cpu: number; busyNs: number; top: { key: string; label: string; ns: number }[] }[];
}
export interface Verdict { status: 'verified' | 'contradicted' | 'unverifiable'; actual?: number | string; note?: string }
export interface RunClaim {
  statement: string;
  assertion: { type: string; from?: number; to?: number; start?: number; ns?: number; [k: string]: unknown };
  verdict: Verdict;
}
export interface InvestigationRun {
  version: 1; id: string; trace: { name: string; provenance: Provenance }; baseline: { name: string } | null;
  model: string; startedAt: string; finishedAt: string; recorded: boolean;
  steps: { i: number; tool: string; input: unknown; ok: boolean; window?: [number, number] }[];
  report: null | {
    summary: string; cause: { category: string; threads: string[]; statement: string };
    claims: RunClaim[]; interpretation: string[]; next_steps: string[]; correctionRounds: number;
  };
  stopReason: string;
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens?: number; costUsd: number };
}
export type RunSummary = Omit<InvestigationRun, 'steps'>;
