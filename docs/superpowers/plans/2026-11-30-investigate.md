# `instant investigate` Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An AI investigator that explains a QNX trace's timing problem in a report where every factual claim is recomputed from the trace by a deterministic verifier.

**Architecture:**
- `trace-engine` gains two pure modules:
  - `query.ts`: read-only questions over the parsed model;
  - `verify.ts`: recomputes typed assertions.
- A new package, `packages/investigate`, runs Claude through the Anthropic SDK Tool Runner. Its tools are the query functions plus `submit_report`. The submit handler runs the verifier and allows one correction round.
- CLI, API, web and MCP all consume the same run format (`InvestigationRun`).

**Tech Stack:**
- Node ≥ 22.18 with TypeScript type stripping (no build step for packages), `node:test`, pnpm workspaces;
- `@anthropic-ai/sdk` with the Tool Runner and `betaTool` JSON-Schema helper;
- React 18 + Vite for the web view.

**Spec:** `docs/superpowers/specs/2026-11-30-investigate-design.md`

## Global Constraints

- Model `claude-opus-5-5`, `thinking: {type: "adaptive"}`, `output_config: {effort: "high"}`. Server-side fallback `fallbacks: "default"` with beta `server-side-fallback-2026-07-01`.
- Total paid API spend for development + eval + recorded runs ≤ **$15**. Log every paid run (tokens, USD) in `docs/evidence/INVESTIGATE_EVAL.md`.
- Never read, print or store the user's API key. Credentials come from the environment only. Never pass a key on the command line.
- Never relax pnpm's `minimumReleaseAge`. Pick an SDK version old enough, and pin it.
- Tools are read-only. No tool writes files or touches the network except the model call itself.
- Every trace shown keeps its provenance label: `QNX capture`, `Synthetic` or `Imported`. Recorded runs are labelled "Recorded run, <model>, <date>".
- At most 20 tool calls per investigation. One correction round.
- UI copy: sentence case, no "→" appended to links, no glyphs outside the Plex latin subset. Use `Glyph` from `apps/web/src/lib.tsx`.
- Imports between packages use relative paths, as today, e.g. `'../../trace-engine/src/index.ts'`.
- Commit after each task; end commit messages with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Deviations from the spec (deliberate)

- **Non-streaming Tool Runner.** It uses `max_tokens: 16000`, which is under the SDK's non-streaming limit. Each turn is short because tools return compact JSON, and the web view shows recorded steps rather than a live stream. Live streaming of steps is left out.
- **No `strict: true` on the assertion schema.** Strict mode limits `anyOf` unions. The verifier already treats a malformed assertion as `unverifiable`, so strictness adds little.
- **Agent loop not driven by a fake client.** The parts that hold the logic are tested without the network: tool dispatch, the submit gate (correction round, freeze), and `buildRun` (tool cap, missing report). The SDK loop itself is checked by the Task 5 paid smoke run.
- **Existing MCP tools are not rewritten onto `query.ts`.** They already work and are tested. Only the new tools use it.

## Review Focus

1. **Claims naming a thread by label instead of `pid:tid`** (e.g. `instant-demo/control`): resolve to the key when unique, otherwise `unverifiable`, never a crash. Test in Task 3.
2. **Windows outside the trace or reversed (`to <= from`)**: `unverifiable` with a reason, and tools return an error result, not a throw out of the loop. Tests in Task 2 and Task 3.
3. **A miss that lies inside unobserved time**: `window_stats` must report `unobservedNs`, and the system prompt must tell the model not to attribute that time to a thread. Test in Task 2.
4. **The model never calls `submit_report`** (hits the tool cap, or ends with text): the run is saved with `report: null` and `stopReason`, and the CLI exits 1 with a clear message. Test in Task 5.
5. **No credentials**: an `Anthropic.AuthenticationError` becomes "Set ANTHROPIC_API_KEY in your shell, then retry" with exit 2, and nothing is written. Test in Task 6.

---

### Task 1: Simulator fault switches (ground truth for the eval)

**Files:**
- Modify: `packages/trace-engine/src/synth.ts:38-46, 86-156`
- Test: `packages/trace-engine/test/engine.test.ts` (append)

**Interfaces:**
- Produces: `ScenarioSpec.faults?: { hog?: boolean; slowServer?: boolean; irqStorm?: boolean }`. With `regression: true`, all three are on, and the output is byte-identical to today's.

- [ ] **Step 1: Write the failing tests** (append to `engine.test.ts`)

```ts
test('regression scenario equals all three faults switched on', () => {
  const all = simulate({ ...SCENARIOS.regression, regression: false, faults: { hog: true, slowServer: true, irqStorm: true } });
  assert.equal(all, simulate(SCENARIOS.regression));
});

test('a single injected fault changes the budget picture', () => {
  const base = analyzeTrace(parseTraceText(simulate(SCENARIOS.baseline))).analysis;
  const hog = analyzeTrace(parseTraceText(simulate({ ...SCENARIOS.baseline, name: 'hog', faults: { hog: true } }))).analysis;
  const v = (a: typeof base) => a.spans.find((s) => s.name === 'control_cycle')!.violations;
  assert.ok(v(hog) > v(base), `hog ${v(hog)} vs base ${v(base)}`);
  assert.ok(analyzeTrace(parseTraceText(simulate({ ...SCENARIOS.baseline, faults: { hog: true } }))).model.threads.has('4106:1'));
});
```

- [ ] **Step 2: Run, expect FAIL** (type error on `faults`, or it's ignored)

Run: `node --test packages/trace-engine/test/engine.test.ts`

- [ ] **Step 3: Implement.** In `ScenarioSpec`, after `regression: boolean;` add:

```ts
  /** Individual injected faults; `regression: true` switches all three on. */
  faults?: { hog?: boolean; slowServer?: boolean; irqStorm?: boolean };
```

Replace `const R = spec.regression;` with:

```ts
  const F = {
    hog: spec.regression || !!spec.faults?.hog,
    slowServer: spec.regression || !!spec.faults?.slowServer,
    irqStorm: spec.regression || !!spec.faults?.irqStorm,
  };
```

Then:
- the sensor compute `R ? 85 + …` becomes `F.slowServer ? 85 + …`;
- `if (R) {` (camera workers) becomes `if (F.hog) {`;
- in the 0x60 IRQ `dur`, `R && rnd() < 0.08` becomes `F.irqStorm && rnd() < 0.08`.

The order of `rnd()` calls is unchanged, so `regression: true` output is identical.

- [ ] **Step 4: Run, expect PASS**, plus the whole suite: `pnpm -s test` (15 + 2 pass)

- [ ] **Step 5: Commit** `git commit -am "Simulator: individual fault switches for ground-truth scenarios"`

---

### Task 2: `query.ts`: read-only questions over a trace

**Files:**
- Create: `packages/trace-engine/src/query.ts`
- Modify: `packages/trace-engine/src/index.ts` (exports)
- Test: `packages/trace-engine/test/query.test.ts`

**Interfaces:**
- Consumes: `TraceModel`, `Analysis`, `gapOverlap`, `threadLabel`, `compareAnalyses`.
- Produces:

```ts
export interface QueryContext { name: string; model: TraceModel; analysis: Analysis; baseline?: { name: string; model: TraceModel; analysis: Analysis } }
export interface WindowThreadRow { key: string; label: string; prio: number | null; runNs: number; readyNs: number; ipcNs: number; otherNs: number }
export interface WindowStats { from: number; to: number; durationNs: number; unobservedNs: number; threads: WindowThreadRow[]; cpus: { cpu: number; busyNs: number; top: { key: string; label: string; ns: number }[] }[] }
export function resolveThread(model: TraceModel, ref: string): string | null
export function windowStats(model: TraceModel, from: number, to: number): WindowStats
export function overview(ctx: QueryContext): object
export function spanInstances(model: TraceModel, name: string, order: 'worst' | 'first', limit: number): { start: number; durationNs: number; overBudget: boolean; unobservedNs: number }[]
export function threadStates(model: TraceModel, thread: string, from: number, to: number, cap?: number): { state: string; start: number; end: number; cpu: number }[]
export function threadMetricsOf(analysis: Analysis, key: string): ThreadMetrics | null
export class QueryError extends Error {}
```

- [ ] **Step 1: Write the failing test** `packages/trace-engine/test/query.test.ts`

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { analyzeTrace, parseTraceText, windowStats, resolveThread, spanInstances, QueryError } from '../src/index.ts';

const reg = analyzeTrace(parseTraceText(gunzipSync(readFileSync(new URL('../../../examples/traces/qnx80-vbox-regression.txt.gz', import.meta.url))).toString('utf8')));
// Worst observed control_cycle miss, the window the web A/B readout was checked against in the browser.
const A = 2042871589, B = 2047814301;
const near = (x: number, want: number, rel = 0.03) => assert.ok(Math.abs(x - want) <= want * rel, `${x} vs ${want}`);

test('window_stats matches the A/B readout around the worst observed miss', () => {
  const w = windowStats(reg.model, A, B);
  const ctrl = w.threads.find((t) => t.key === '794651:3')!;
  near(ctrl.runNs, 4_530_000);
  near(ctrl.readyNs, 313_800, 0.05);
  near(ctrl.ipcNs, 97_400, 0.05);
  assert.equal(w.threads[0].key, '794651:3');
  assert.ok(w.cpus.find((c) => c.cpu === 1)!.busyNs > 0.9 * (B - A));
  assert.ok(!w.threads.some((t) => /idle/.test(t.label) && t.prio === 0), 'kernel idle threads excluded');
});

test('window_stats reports unobserved time inside a silent gap', () => {
  const g = reg.model.gaps[0];
  const w = windowStats(reg.model, g.start, g.end);
  assert.equal(w.unobservedNs, g.end - g.start);
});

test('bad windows and unknown threads are errors, not crashes', () => {
  assert.throws(() => windowStats(reg.model, B, A), QueryError);
  assert.equal(resolveThread(reg.model, 'nope'), null);
  assert.equal(resolveThread(reg.model, 'instant-demo/control'), '794651:3');
  assert.equal(resolveThread(reg.model, '794651:3'), '794651:3');
});

test('span_instances worst-first flags unobserved overruns', () => {
  const worst = spanInstances(reg.model, 'control_cycle', 'worst', 3);
  assert.equal(worst.length, 3);
  assert.ok(worst[0].durationNs >= worst[1].durationNs);
  assert.ok(worst[0].unobservedNs > 0, 'the 106 ms worst instance lies in a gap');
});
```

- [ ] **Step 2: Run, expect FAIL** (`windowStats` not exported): `node --test packages/trace-engine/test/query.test.ts`

- [ ] **Step 3: Implement** `packages/trace-engine/src/query.ts`

```ts
import { gapOverlap, threadLabel } from './model.ts';
import { compareAnalyses } from './compare.ts';
import { fmtNs } from './stats.ts';
import type { Analysis, ThreadMetrics, TraceModel } from './types.ts';

export class QueryError extends Error {}

export interface QueryContext { name: string; model: TraceModel; analysis: Analysis; baseline?: { name: string; model: TraceModel; analysis: Analysis } }
export interface WindowThreadRow { key: string; label: string; prio: number | null; runNs: number; readyNs: number; ipcNs: number; otherNs: number }
export interface WindowStats {
  from: number; to: number; durationNs: number; unobservedNs: number;
  threads: WindowThreadRow[];
  cpus: { cpu: number; busyNs: number; top: { key: string; label: string; ns: number }[] }[];
}

function checkWindow(model: TraceModel, from: number, to: number) {
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) throw new QueryError(`window must have to > from (got ${from}, ${to})`);
  if (to <= model.start || from >= model.end) throw new QueryError(`window ${fmtNs(from)}..${fmtNs(to)} is outside the trace (0..${fmtNs(model.end)})`);
}

const isKernelIdle = (label: string, prio: number | null) => prio === 0 && /idle/.test(label);

/** Accepts "pid:tid", "process/name", "name", or a label ending in "[pid:tid]". Returns null unless exactly one thread matches. */
export function resolveThread(model: TraceModel, ref: string): string | null {
  const r = ref.trim();
  if (model.threads.has(r)) return r;
  const m = /\[(\d+:\d+)\]\s*$/.exec(r);
  if (m && model.threads.has(m[1])) return m[1];
  const hits = [...model.threads.values()].filter((t) => {
    const l = threadLabel(t).replace(/\s*\[\d+:\d+\]$/, '');
    return l === r || t.name === r;
  });
  return hits.length === 1 ? hits[0].key : null;
}

export function windowStats(model: TraceModel, from: number, to: number): WindowStats {
  checkWindow(model, from, to);
  const d = to - from;
  const ov = (s: number, e: number) => Math.max(0, Math.min(e, to) - Math.max(s, from));
  const threads: WindowThreadRow[] = [];
  for (const th of model.threads.values()) {
    const label = threadLabel(th);
    if (th.idle || isKernelIdle(label, th.prio)) continue;
    const r: WindowThreadRow = { key: th.key, label, prio: th.prio, runNs: 0, readyNs: 0, ipcNs: 0, otherNs: 0 };
    for (const iv of th.intervals) {
      if (iv.end <= from) continue;
      if (iv.start >= to) break;
      const o = ov(iv.start, iv.end);
      if (iv.state === 'RUNNING') r.runNs += o;
      else if (iv.state === 'READY') r.readyNs += o;
      else if (iv.state === 'SEND' || iv.state === 'REPLY') r.ipcNs += o;
      else r.otherNs += o;
    }
    const parked = r.runNs + r.readyNs === 0 && r.ipcNs >= 0.99 * d;
    if (r.runNs + r.readyNs + r.ipcNs > 0 && !parked) threads.push(r);
  }
  threads.sort((p, q) => q.runNs + q.readyNs - (p.runNs + p.readyNs) || q.ipcNs - p.ipcNs);
  const cpus = model.runByCpu.map((list, cpu) => {
    const by = new Map<string, number>();
    let busyNs = 0;
    for (const s of list) {
      if (s.start >= to) break;
      const o = ov(s.start, s.end);
      if (!o) continue;
      const th = model.threads.get(s.key);
      if (th?.idle) continue;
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
```

Add to `index.ts`:

```ts
export { windowStats, resolveThread, spanInstances, threadStates, threadMetricsOf, overview, QueryError } from './query.ts';
export type { QueryContext, WindowStats, WindowThreadRow } from './query.ts';
```

- [ ] **Step 4: Run, expect PASS.** If the RUNNING figure differs from 4.53 ms by more than 3 %, report the real value. Do **not** widen the tolerance: the web readout was computed from timeline segments, so investigate whether `timelineWindow` merges segments before changing anything.

- [ ] **Step 5: Commit** `git add packages/trace-engine && git commit -m "Engine: read-only query layer (window stats, spans, thread states)"`

---

### Task 3: `verify.ts`: typed assertions recomputed from the trace

**Files:**
- Create: `packages/trace-engine/src/verify.ts`
- Modify: `packages/trace-engine/src/index.ts`
- Test: `packages/trace-engine/test/verify.test.ts`

**Interfaces:**
- Consumes: `QueryContext`, `windowStats`, `resolveThread`, `compareAnalyses`, `gapOverlap`.
- Produces:

```ts
export type StateBucket = 'RUNNING' | 'READY' | 'SEND_REPLY' | 'OTHER';
export type Assertion =
  | { type: 'state_time'; thread: string; state: StateBucket; from: number; to: number; ns: number }
  | { type: 'cpu_share'; thread: string; cpu: number; from: number; to: number; ns: number }
  | { type: 'span_duration'; span: string; start: number; ns: number }
  | { type: 'span_count'; span: string; field: 'count' | 'violations'; value: number }
  | { type: 'ready_latency'; thread: string; percentile: 'p50' | 'p99' | 'max'; ns: number }
  | { type: 'unobserved'; from: number; to: number; ns: number }
  | { type: 'metric_delta'; subject: string; metric: string; baseline: number; candidate: number }
  | { type: 'preempted_by'; victim: string; culprit: string; from: number; to: number };
export interface Verdict { status: 'verified' | 'contradicted' | 'unverifiable'; actual?: number | string; note?: string }
export function verifyAssertion(ctx: QueryContext, a: Assertion): Verdict
export const ASSERTION_SCHEMA: object // JSON Schema (oneOf) used by the agent tool
```

- [ ] **Step 1: Write the failing test** `packages/trace-engine/test/verify.test.ts`

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { analyzeTrace, parseTraceText, verifyAssertion, simulate, SCENARIOS } from '../src/index.ts';
import type { QueryContext } from '../src/index.ts';

const load = (f: string) => analyzeTrace(parseTraceText(gunzipSync(readFileSync(new URL(`../../../examples/traces/${f}`, import.meta.url))).toString('utf8')));
const reg = load('qnx80-vbox-regression.txt.gz');
const base = load('qnx80-vbox-baseline.txt.gz');
const ctx: QueryContext = { name: 'qnx-regression', ...reg, baseline: { name: 'qnx-baseline', ...base } };
const A = 2042871589, B = 2047814301;

test('state_time: true claim verified, false claim contradicted with the real value', () => {
  assert.equal(verifyAssertion(ctx, { type: 'state_time', thread: '794651:3', state: 'RUNNING', from: A, to: B, ns: 4_530_000 }).status, 'verified');
  const bad = verifyAssertion(ctx, { type: 'state_time', thread: '794651:3', state: 'READY', from: A, to: B, ns: 3_000_000 });
  assert.equal(bad.status, 'contradicted');
  assert.ok(typeof bad.actual === 'number' && bad.actual < 400_000);
});

test('labels resolve to pid:tid; unknown threads and bad windows are unverifiable', () => {
  assert.equal(verifyAssertion(ctx, { type: 'state_time', thread: 'instant-demo/control', state: 'RUNNING', from: A, to: B, ns: 4_530_000 }).status, 'verified');
  assert.equal(verifyAssertion(ctx, { type: 'state_time', thread: 'ghost', state: 'RUNNING', from: A, to: B, ns: 1 }).status, 'unverifiable');
  assert.equal(verifyAssertion(ctx, { type: 'unobserved', from: B, to: A, ns: 0 }).status, 'unverifiable');
});

test('span facts: duration of the instance at a start, counts are exact', () => {
  const s = reg.model.spans.find((x) => x.name === 'control_cycle' && x.start >= A - 1 && x.start <= A + 1)!;
  assert.equal(verifyAssertion(ctx, { type: 'span_duration', span: 'control_cycle', start: s.start, ns: s.duration }).status, 'verified');
  assert.equal(verifyAssertion(ctx, { type: 'span_count', span: 'control_cycle', field: 'violations', value: 416 }).status, 'verified');
  assert.equal(verifyAssertion(ctx, { type: 'span_count', span: 'control_cycle', field: 'violations', value: 415 }).status, 'contradicted');
});

test('metric_delta checks against the baseline comparison', () => {
  const v = verifyAssertion(ctx, { type: 'metric_delta', subject: 'control_cycle', metric: 'budget violation rate', baseline: 7.0, candidate: 14.1 });
  assert.notEqual(v.status, 'contradicted', JSON.stringify(v));
});

test('preempted_by on the synthetic regression: camera worker ran while control was READY', () => {
  const syn = analyzeTrace(parseTraceText(simulate(SCENARIOS.regression)));
  const sctx: QueryContext = { name: 'syn', ...syn };
  const miss = syn.model.spans.filter((x) => x.name === 'control_cycle').sort((a, b) => b.duration - a.duration)[0];
  const v1 = verifyAssertion(sctx, { type: 'preempted_by', victim: '4101:1', culprit: '4106:1', from: miss.start, to: miss.end });
  const v2 = verifyAssertion(sctx, { type: 'preempted_by', victim: '4101:1', culprit: '4106:2', from: miss.start, to: miss.end });
  assert.ok(v1.status === 'verified' || v2.status === 'verified', JSON.stringify([v1, v2]));
  assert.equal(verifyAssertion(sctx, { type: 'preempted_by', victim: '4101:1', culprit: '4104:1', from: miss.start, to: miss.end }).status, 'contradicted');
});
```

Before relying on the `metric_delta` test, check the exact `subject`/`metric` strings with:

`node -e "import('./packages/trace-engine/src/index.ts')…"`

Simpler: add a temporary `console.log(compareAnalyses(base.analysis, reg.analysis).regressions.slice(0,5))` in the test, run it, then copy the exact strings into the assertion and delete the log.

- [ ] **Step 2: Run, expect FAIL**: `node --test packages/trace-engine/test/verify.test.ts`

- [ ] **Step 3: Implement** `packages/trace-engine/src/verify.ts`

```ts
import { compareAnalyses } from './compare.ts';
import { gapOverlap } from './model.ts';
import { resolveThread, windowStats, QueryError } from './query.ts';
import type { QueryContext } from './query.ts';

export type StateBucket = 'RUNNING' | 'READY' | 'SEND_REPLY' | 'OTHER';
export type Assertion =
  | { type: 'state_time'; thread: string; state: StateBucket; from: number; to: number; ns: number }
  | { type: 'cpu_share'; thread: string; cpu: number; from: number; to: number; ns: number }
  | { type: 'span_duration'; span: string; start: number; ns: number }
  | { type: 'span_count'; span: string; field: 'count' | 'violations'; value: number }
  | { type: 'ready_latency'; thread: string; percentile: 'p50' | 'p99' | 'max'; ns: number }
  | { type: 'unobserved'; from: number; to: number; ns: number }
  | { type: 'metric_delta'; subject: string; metric: string; baseline: number; candidate: number }
  | { type: 'preempted_by'; victim: string; culprit: string; from: number; to: number };
export interface Verdict { status: 'verified' | 'contradicted' | 'unverifiable'; actual?: number | string; note?: string }

/** Durations: within 5 % or 2 µs, whichever is larger. */
const closeNs = (claim: number, actual: number) => Math.abs(claim - actual) <= Math.max(0.05 * Math.abs(actual), 2_000);
const closeRel = (claim: number, actual: number) => (actual === 0 ? Math.abs(claim) < 1e-9 : Math.abs(claim - actual) <= 0.05 * Math.abs(actual));
const judge = (ok: boolean, actual: number | string, note?: string): Verdict => ({ status: ok ? 'verified' : 'contradicted', actual, note });
const unv = (note: string): Verdict => ({ status: 'unverifiable', note });

export function verifyAssertion(ctx: QueryContext, a: Assertion): Verdict {
  const m = ctx.model;
  try {
    switch (a.type) {
      case 'state_time': {
        const key = resolveThread(m, a.thread);
        if (!key) return unv(`unknown or ambiguous thread "${a.thread}"`);
        const w = windowStats(m, a.from, a.to);
        const r = w.threads.find((t) => t.key === key);
        const actual = !r ? 0 : a.state === 'RUNNING' ? r.runNs : a.state === 'READY' ? r.readyNs : a.state === 'SEND_REPLY' ? r.ipcNs : r.otherNs;
        return judge(closeNs(a.ns, actual), actual);
      }
      case 'cpu_share': {
        const key = resolveThread(m, a.thread);
        if (!key) return unv(`unknown or ambiguous thread "${a.thread}"`);
        const list = m.runByCpu[a.cpu];
        if (!list) return unv(`no CPU ${a.cpu}`);
        windowStats(m, a.from, a.to); // window check
        let actual = 0;
        for (const s of list) if (s.key === key) actual += Math.max(0, Math.min(s.end, a.to) - Math.max(s.start, a.from));
        return judge(closeNs(a.ns, actual), actual);
      }
      case 'span_duration': {
        const cands = m.spans.filter((s) => s.name === a.span);
        if (!cands.length) return unv(`no span "${a.span}"`);
        const s = cands.reduce((best, x) => (Math.abs(x.start - a.start) < Math.abs(best.start - a.start) ? x : best));
        if (Math.abs(s.start - a.start) > 10_000) return unv(`no "${a.span}" instance starts within 10 µs of ${a.start}`);
        return judge(closeNs(a.ns, s.duration), s.duration);
      }
      case 'span_count': {
        const sm = ctx.analysis.spans.find((s) => s.name === a.span);
        if (!sm) return unv(`no span "${a.span}"`);
        const actual = a.field === 'count' ? sm.stats.count : sm.violations;
        return judge(a.value === actual, actual);
      }
      case 'ready_latency': {
        const key = resolveThread(m, a.thread);
        const t = key ? ctx.analysis.threads.find((x) => x.key === key) : null;
        if (!t) return unv(`unknown or ambiguous thread "${a.thread}"`);
        const actual = t.readyLatency[a.percentile];
        return judge(closeRel(a.ns, actual) || closeNs(a.ns, actual), actual);
      }
      case 'unobserved': {
        if (!(a.to > a.from)) return unv('window must have to > from');
        const actual = gapOverlap(m, a.from, a.to);
        return judge(closeNs(a.ns, actual), actual);
      }
      case 'metric_delta': {
        if (!ctx.baseline) return unv('no baseline trace in this investigation');
        const c = compareAnalyses(ctx.baseline.analysis, ctx.analysis);
        const d = c.deltas.find((x) => x.subject === a.subject && x.metric === a.metric);
        if (!d) return unv(`no compared metric "${a.metric}" for "${a.subject}"`);
        return judge(closeRel(a.baseline, d.baseline) && closeRel(a.candidate, d.candidate), `${d.baseline} -> ${d.candidate}`);
      }
      case 'preempted_by': {
        const v = resolveThread(m, a.victim);
        const c = resolveThread(m, a.culprit);
        if (!v || !c) return unv('unknown or ambiguous thread');
        if (!(a.to > a.from)) return unv('window must have to > from');
        const ready = m.threads.get(v)!.intervals.filter((i) => i.state === 'READY' && i.end > a.from && i.start < a.to);
        const running = m.threads.get(c)!.intervals.filter((i) => i.state === 'RUNNING' && i.end > a.from && i.start < a.to);
        let overlap = 0;
        for (const r of ready) for (const x of running) overlap += Math.max(0, Math.min(r.end, x.end, a.to) - Math.max(r.start, x.start, a.from));
        return judge(overlap >= 1_000, overlap, 'ns the culprit was RUNNING while the victim was READY');
      }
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
  ],
};
```

Add to `index.ts`:

```ts
export { verifyAssertion, ASSERTION_SCHEMA } from './verify.ts';
export type { Assertion, Verdict, StateBucket } from './verify.ts';
```

- [ ] **Step 4: Run, expect PASS**, then `pnpm -s test` (all green).

- [ ] **Step 5: Commit** `git commit -m "Engine: assertion verifier for trace claims"` (stage `packages/trace-engine`).

---

### Task 4: MCP: `window_stats` and `verify_claims` tools

**Files:**
- Modify: `packages/mcp/src/server.ts` (tool list ~line 40-72, `call()` ~line 75-120)
- Test: `packages/mcp/test/mcp.test.ts` if it exists; otherwise create it

**Interfaces:**
- Consumes: `windowStats`, `verifyAssertion`, `ASSERTION_SCHEMA`, and the existing `load(path)` in server.ts, which returns `{ analysis, model }`.

- [ ] **Step 1: Check for existing MCP tests:** `ls packages/mcp/test`. If there are none, create `packages/mcp/test/mcp.test.ts`. It spawns the server and sends `tools/call` over stdio, following the JSON-RPC lines the server already handles:

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

function rpc(lines: object[]): Promise<any[]> {
  const p = spawn(process.execPath, [fileURLToPath(new URL('../src/server.ts', import.meta.url))], { stdio: ['pipe', 'pipe', 'inherit'] });
  let out = '';
  p.stdout.on('data', (d) => (out += d));
  for (const l of lines) p.stdin.write(JSON.stringify(l) + '\n');
  p.stdin.end();
  return new Promise((res) => p.on('close', () => res(out.trim().split('\n').map((l) => JSON.parse(l)))));
}
const path = fileURLToPath(new URL('../../../examples/traces/synthetic-regression.txt', import.meta.url));

test('window_stats and verify_claims over MCP', async () => {
  const [w, v] = await rpc([
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'window_stats', arguments: { path, from_ns: 0, to_ns: 50_000_000 } } },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'verify_claims', arguments: { path, claims: [{ type: 'unobserved', from: 0, to: 1_000_000, ns: 0 }] } } },
  ]);
  const ws = JSON.parse(w.result.content[0].text);
  assert.ok(ws.threads.length > 0);
  const vs = JSON.parse(v.result.content[0].text);
  assert.equal(vs[0].status, 'verified');
});
```

Read the server's `tools/call` response shape first (`grep -n "tools/call" -A 12 packages/mcp/src/server.ts`). If it differs from `result.content[0].text`, adapt the test's two `JSON.parse` lines to the real shape.

- [ ] **Step 2: Run, expect FAIL** (unknown tool): `node --test packages/mcp/test/mcp.test.ts`

- [ ] **Step 3: Implement.** Add to the tool list:

```ts
  {
    name: 'window_stats',
    description: 'For a time window: ns each thread spent RUNNING, READY, SEND/REPLY-blocked; per-CPU occupancy and top threads; unobserved (no-event) ns. Times are ns from trace start.',
    inputSchema: { type: 'object', properties: { path: pathProp, from_ns: { type: 'number' }, to_ns: { type: 'number' } }, required: ['path', 'from_ns', 'to_ns'] },
  },
  {
    name: 'verify_claims',
    description: 'Recompute typed claims about a trace and return verified / contradicted / unverifiable for each, with the actual value. Use before stating timing facts.',
    inputSchema: { type: 'object', properties: { path: pathProp, baseline: { ...pathProp, description: 'Optional baseline trace, needed for metric_delta claims' }, claims: { type: 'array', items: ASSERTION_SCHEMA } }, required: ['path', 'claims'] },
  },
```

Add to `call()`:

```ts
    case 'window_stats': {
      const { model } = load(a.path);
      return windowStats(model, Number(a.from_ns), Number(a.to_ns));
    }
    case 'verify_claims': {
      const x = load(a.path);
      const b = a.baseline ? load(a.baseline) : undefined;
      const ctx = { name: String(a.path), ...x, baseline: b ? { name: String(a.baseline), ...b } : undefined };
      return (a.claims as Assertion[]).map((c) => ({ claim: c, ...verifyAssertion(ctx, c) }));
    }
```

Add `windowStats, verifyAssertion, ASSERTION_SCHEMA` and `type Assertion` to the server's imports from the engine.

- [ ] **Step 4: Run, expect PASS.** Then `pnpm -s test`. Extend the root test glob only if needed: the existing `packages/*/test/*.test.ts` already matches.

- [ ] **Step 5: Commit** `git commit -m "MCP: window_stats and verify_claims tools"`

---

### Task 5: `packages/investigate`: tools, submit gate, agent loop, run format

**Files:**
- Create: `packages/investigate/package.json`
- Create: `packages/investigate/src/run.ts` (types + cost)
- Create: `packages/investigate/src/tools.ts` (tool defs + dispatch, no SDK)
- Create: `packages/investigate/src/gate.ts` (submit_report state machine)
- Create: `packages/investigate/src/agent.ts` (SDK Tool Runner)
- Create: `packages/investigate/src/index.ts`
- Test: `packages/investigate/test/investigate.test.ts`

**Interfaces:**
- Consumes: `QueryContext`, `overview`, `windowStats`, `spanInstances`, `threadStates`, `threadMetricsOf`, `resolveThread`, `verifyAssertion`, `ASSERTION_SCHEMA`, `QueryError`, and the `Finding`s in `analysis.findings`.
- Produces:

```ts
// run.ts
export type CauseCategory = 'preemption' | 'ipc_server' | 'interrupt' | 'cpu_saturation' | 'unobserved' | 'none' | 'other';
export interface Claim { statement: string; assertion: Assertion }
export interface ReportInput { summary: string; cause: { category: CauseCategory; threads: string[]; statement: string }; claims: Claim[]; interpretation: string[]; next_steps: string[] }
export interface VerifiedClaim extends Claim { verdict: Verdict }
export interface FinalReport extends Omit<ReportInput, 'claims'> { claims: VerifiedClaim[]; correctionRounds: number }
export interface Step { i: number; tool: string; input: unknown; ok: boolean; window?: [number, number] }
export interface InvestigationRun {
  version: 1; id: string; trace: { name: string; provenance: string }; baseline: { name: string } | null;
  model: string; startedAt: string; finishedAt: string; recorded: boolean;
  steps: Step[]; report: FinalReport | null; stopReason: string;
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number; costUsd: number };
}
export function costUsd(u: { inputTokens: number; outputTokens: number; cacheReadTokens: number }): number
// tools.ts
export const TOOL_DEFS: { name: string; description: string; input_schema: object }[]
export function runTool(ctx: QueryContext, name: string, input: Record<string, unknown>): { ok: boolean; content: string; window?: [number, number] }
// gate.ts
export class SubmitGate { constructor(ctx: QueryContext); submit(input: ReportInput): { accepted: boolean; message: string }; final: FinalReport | null }
// agent.ts
export interface InvestigateOptions { ctx: QueryContext; question?: string; maxToolCalls?: number; client?: Anthropic; onStep?: (s: Step) => void }
export async function investigate(opts: InvestigateOptions): Promise<InvestigationRun>
export const MODEL = 'claude-opus-5-5';
```

- [ ] **Step 1: Pick and install the SDK.** Check the versions that are old enough:

Run: `npm view @anthropic-ai/sdk time --json | node -e "const t=JSON.parse(require('fs').readFileSync(0));const now=Date.now();console.log(Object.entries(t).filter(([v,d])=>/^\d+\.\d+\.\d+$/.test(v)&&now-new Date(d)>3*864e5).slice(-3))"`

Choose the newest version older than 3 days. Then create `packages/investigate/package.json`:

```json
{
  "name": "@critical-instant/investigate",
  "version": "0.1.0",
  "description": "AI investigator whose every claim is verified against the QNX trace",
  "type": "module",
  "license": "Apache-2.0",
  "dependencies": { "@critical-instant/trace-engine": "workspace:*", "@anthropic-ai/sdk": "<exact version>" }
}
```

Run `pnpm install`. Expected: success, with no `minimumReleaseAge` error. If it errors, pick an older version. Do not change the policy.

Verify that the helper exists: `ls node_modules/.pnpm/@anthropic-ai+sdk@*/node_modules/@anthropic-ai/sdk/helpers/beta/ | grep -i json`. Expected: a `json-schema` entry. If it is missing, the version predates `betaTool`; pick a newer, aged version.

- [ ] **Step 2: Write the failing tests** `packages/investigate/test/investigate.test.ts` (no network)

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeTrace, parseTraceText, simulate, SCENARIOS } from '../../trace-engine/src/index.ts';
import type { QueryContext } from '../../trace-engine/src/index.ts';
import { runTool, TOOL_DEFS } from '../src/tools.ts';
import { SubmitGate } from '../src/gate.ts';
import { costUsd } from '../src/run.ts';
import type { ReportInput } from '../src/run.ts';

const syn = analyzeTrace(parseTraceText(simulate(SCENARIOS.regression)));
const ctx: QueryContext = { name: 'sample-regression', ...syn };
const vio = syn.analysis.spans.find((s) => s.name === 'control_cycle')!.violations;
const report = (value: number): ReportInput => ({
  summary: 's', cause: { category: 'preemption', threads: ['4106:1'], statement: 'c' },
  claims: [{ statement: `control_cycle missed ${value} times`, assertion: { type: 'span_count', span: 'control_cycle', field: 'violations', value } }],
  interpretation: [], next_steps: [],
});

test('tool defs are unique and include submit_report', () => {
  const names = TOOL_DEFS.map((t) => t.name);
  assert.equal(new Set(names).size, names.length);
  assert.ok(names.includes('submit_report'));
});

test('tools return errors as results, never throw', () => {
  const r = runTool(ctx, 'window_stats', { from_ns: 10, to_ns: 5 });
  assert.equal(r.ok, false);
  assert.match(r.content, /to > from/);
  assert.equal(runTool(ctx, 'nope', {}).ok, false);
  const w = runTool(ctx, 'window_stats', { from_ns: 0, to_ns: 20_000_000 });
  assert.equal(w.ok, true);
  assert.deepEqual(w.window, [0, 20_000_000]);
});

test('gate: contradicted claim gets one correction round, then is kept and marked', () => {
  const g = new SubmitGate(ctx);
  const first = g.submit(report(vio + 3));
  assert.equal(first.accepted, false);
  assert.match(first.message, /contradicted/);
  const second = g.submit(report(vio + 3));
  assert.equal(second.accepted, true);
  assert.equal(g.final!.claims[0].verdict.status, 'contradicted');
  assert.equal(g.final!.correctionRounds, 1);
  assert.equal(g.submit(report(vio)).accepted, false, 'no resubmission after acceptance');
});

test('gate: all-verified report is accepted at once', () => {
  const g = new SubmitGate(ctx);
  assert.equal(g.submit(report(vio)).accepted, true);
  assert.equal(g.final!.claims[0].verdict.status, 'verified');
});

test('cost uses Opus 5.5 rates', () => {
  assert.equal(costUsd({ inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadTokens: 0 }), 24);
});
```

- [ ] **Step 3: Run, expect FAIL** (modules missing): `node --test packages/investigate/test/investigate.test.ts`

- [ ] **Step 4: Implement `run.ts`**

```ts
import type { Assertion, Verdict } from '../../trace-engine/src/index.ts';

export type CauseCategory = 'preemption' | 'ipc_server' | 'interrupt' | 'cpu_saturation' | 'unobserved' | 'none' | 'other';
export interface Claim { statement: string; assertion: Assertion }
export interface ReportInput { summary: string; cause: { category: CauseCategory; threads: string[]; statement: string }; claims: Claim[]; interpretation: string[]; next_steps: string[] }
export interface VerifiedClaim extends Claim { verdict: Verdict }
export interface FinalReport extends Omit<ReportInput, 'claims'> { claims: VerifiedClaim[]; correctionRounds: number }
export interface Step { i: number; tool: string; input: unknown; ok: boolean; window?: [number, number] }
export interface InvestigationRun {
  version: 1; id: string; trace: { name: string; provenance: string }; baseline: { name: string } | null;
  model: string; startedAt: string; finishedAt: string; recorded: boolean;
  steps: Step[]; report: FinalReport | null; stopReason: string;
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number; costUsd: number };
}

/** Claude Opus 5.5 list prices, USD per million tokens (input 4, output 20, cache read 0.20). */
export function costUsd(u: { inputTokens: number; outputTokens: number; cacheReadTokens: number }): number {
  return Math.round(((u.inputTokens * 4 + u.outputTokens * 20 + u.cacheReadTokens * 0.2) / 1e6) * 10000) / 10000;
}
```

- [ ] **Step 5: Implement `tools.ts`**

```ts
import { ASSERTION_SCHEMA, QueryError, overview, resolveThread, spanInstances, threadMetricsOf, threadStates, windowStats } from '../../trace-engine/src/index.ts';
import type { QueryContext } from '../../trace-engine/src/index.ts';

const n = { type: 'number' };
const s = { type: 'string' };
const o = (props: Record<string, unknown>, required: string[]) => ({ type: 'object', additionalProperties: false, properties: props, required });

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
  if (!Number.isFinite(x)) throw new QueryError(`${name} must be a number`);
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
```

- [ ] **Step 6: Implement `gate.ts`**

```ts
import { verifyAssertion } from '../../trace-engine/src/index.ts';
import type { QueryContext } from '../../trace-engine/src/index.ts';
import type { FinalReport, ReportInput } from './run.ts';

/** submit_report: verify every claim; one correction round for contradicted claims; then accept and freeze. */
export class SubmitGate {
  final: FinalReport | null = null;
  private rounds = 0;
  constructor(private ctx: QueryContext) {}

  submit(input: ReportInput): { accepted: boolean; message: string } {
    if (this.final) return { accepted: false, message: 'A report was already accepted. Stop now.' };
    if (!input || !Array.isArray(input.claims) || !input.cause) return { accepted: false, message: 'error: report must have summary, cause, claims, interpretation, next_steps' };
    const claims = input.claims.map((c) => ({ ...c, verdict: verifyAssertion(this.ctx, c.assertion) }));
    const bad = claims.filter((c) => c.verdict.status === 'contradicted');
    if (bad.length && this.rounds === 0) {
      this.rounds = 1;
      return {
        accepted: false,
        message: `${bad.length} claim(s) contradicted by the trace. Fix or drop them and call submit_report once more:\n` +
          bad.map((c) => `- "${c.statement}": claimed ${JSON.stringify(c.assertion)}, actual ${String(c.verdict.actual)}`).join('\n'),
      };
    }
    this.final = { ...input, claims, correctionRounds: this.rounds };
    const tally = (k: string) => claims.filter((c) => c.verdict.status === k).length;
    return { accepted: true, message: `Report accepted: ${tally('verified')} verified, ${tally('contradicted')} contradicted, ${tally('unverifiable')} unverifiable. Stop now.` };
  }
}
```

- [ ] **Step 7: Run tests, expect PASS**: `node --test packages/investigate/test/investigate.test.ts`

- [ ] **Step 8: Implement `agent.ts`.** Use the Tool Runner with JSON-Schema `betaTool`. Every tool's `run` dispatches to `runTool`/`gate` and records a `Step`. Usage is summed over every message the runner yields.

```ts
import Anthropic from '@anthropic-ai/sdk';
import { betaTool } from '@anthropic-ai/sdk/helpers/beta/json-schema';
import { randomUUID } from 'node:crypto';
import type { QueryContext } from '../../trace-engine/src/index.ts';
import { TOOL_DEFS, runTool } from './tools.ts';
import { SubmitGate } from './gate.ts';
import { costUsd } from './run.ts';
import type { InvestigationRun, ReportInput, Step } from './run.ts';

export const MODEL = 'claude-opus-5-5';

const SYSTEM = `You investigate timing problems in QNX 8.0 kernel traces for a real-time engineer.
Facts you can rely on:
- Times are nanoseconds from the start of the trace. Threads are "pid:tid".
- Thread states: RUNNING (on a CPU), READY (runnable, waiting for a CPU), SEND/REPLY (blocked in QNX message passing on a server), RECEIVE (a server waiting for work), others are blocked or sleeping.
- "Unobserved" time is a stretch with no events on any CPU (for example the VM was descheduled by its hypervisor). Never attribute unobserved time to a thread; say it is unobserved.
- Provenance matters: a synthetic trace is simulated; a live trace was captured on QNX.
Method: start with overview, look at the worst observed budget misses, measure the windows around them with window_stats and thread_states, and compare with the baseline if one is given. Prefer a few precise measurements over many broad ones.
Reporting: call submit_report once. Every factual statement must be a claim with an assertion the engine will recompute; copy numbers from tool results, do not round them by more than 1 %. Put judgement and hypotheses in interpretation. If the evidence does not support a cause, use category "none" or "other" and say why. Name culprit threads by pid:tid in cause.threads.`;

export interface InvestigateOptions { ctx: QueryContext; question?: string; maxToolCalls?: number; client?: Anthropic; onStep?: (s: Step) => void }

export async function investigate(opts: InvestigateOptions): Promise<InvestigationRun> {
  const { ctx } = opts;
  const max = opts.maxToolCalls ?? 20;
  const client = opts.client ?? new Anthropic();
  const gate = new SubmitGate(ctx);
  const steps: Step[] = [];
  const startedAt = new Date().toISOString();
  const record = (tool: string, input: unknown, ok: boolean, window?: [number, number]) => {
    const s: Step = { i: steps.length + 1, tool, input, ok, window };
    steps.push(s);
    opts.onStep?.(s);
  };
  const capped = () => steps.length >= max;

  const tools = TOOL_DEFS.map((d) =>
    betaTool({
      name: d.name,
      description: d.description,
      inputSchema: d.input_schema as never,
      run: async (input: unknown) => {
        if (capped()) return `error: tool-call limit (${max}) reached; call submit_report now with what you have.`;
        if (d.name === 'submit_report') {
          const r = gate.submit(input as ReportInput);
          record(d.name, { claims: (input as ReportInput)?.claims?.length ?? 0 }, r.accepted);
          return r.message;
        }
        const r = runTool(ctx, d.name, (input ?? {}) as Record<string, unknown>);
        record(d.name, input, r.ok, r.window);
        return r.content;
      },
    }),
  );

  const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
  let stopReason = 'unknown';
  const runner = client.beta.messages.toolRunner({
    model: MODEL,
    max_tokens: 16000,
    max_iterations: max + 4,
    thinking: { type: 'adaptive' },
    output_config: { effort: 'high' },
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: SYSTEM,
    tools,
    messages: [{ role: 'user', content: opts.question ?? `Investigate the timing problems in trace "${ctx.name}"${ctx.baseline ? ` compared with baseline "${ctx.baseline.name}"` : ''}. Explain the worst observed deadline misses and their cause.` }],
  } as never);
  for await (const message of runner as AsyncIterable<Anthropic.Beta.BetaMessage>) {
    usage.inputTokens += message.usage.input_tokens;
    usage.outputTokens += message.usage.output_tokens;
    usage.cacheReadTokens += message.usage.cache_read_input_tokens ?? 0;
    stopReason = message.stop_reason ?? stopReason;
    if (gate.final) break;
  }
  return buildRun({ ctx, gate, steps, usage, startedAt, lastStopReason: stopReason, maxToolCalls: max });
}

/** Assembles the run record; pure, so the no-report paths are unit-tested. */
export function buildRun(p: { ctx: QueryContext; gate: SubmitGate; steps: Step[]; usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number }; startedAt: string; lastStopReason: string; maxToolCalls: number }): InvestigationRun {
  const { ctx, gate, steps, usage } = p;
  return {
    version: 1, id: randomUUID(),
    trace: { name: ctx.name, provenance: ctx.analysis.meta.provenance },
    baseline: ctx.baseline ? { name: ctx.baseline.name } : null,
    model: MODEL, startedAt: p.startedAt, finishedAt: new Date().toISOString(), recorded: false,
    steps, report: gate.final,
    stopReason: gate.final ? 'report_accepted' : steps.length >= p.maxToolCalls ? 'tool_limit' : p.lastStopReason,
    usage: { ...usage, costUsd: costUsd(usage) },
  };
}
```

Append to `investigate.test.ts`. The import is fine without a key, because the SDK client is only created inside `investigate()`:

```ts
import { buildRun } from '../src/agent.ts';

test('a run that never submits is saved with report null and the reason', () => {
  const steps = Array.from({ length: 20 }, (_, i) => ({ i: i + 1, tool: 'window_stats', input: {}, ok: true }));
  const u = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
  const capped = buildRun({ ctx, gate: new SubmitGate(ctx), steps, usage: u, startedAt: '', lastStopReason: 'tool_use', maxToolCalls: 20 });
  assert.equal(capped.report, null);
  assert.equal(capped.stopReason, 'tool_limit');
  const ended = buildRun({ ctx, gate: new SubmitGate(ctx), steps: steps.slice(0, 3), usage: u, startedAt: '', lastStopReason: 'end_turn', maxToolCalls: 20 });
  assert.equal(ended.stopReason, 'end_turn');
});
```

Run `node --test packages/investigate/test/investigate.test.ts`. Expected: PASS.

`src/index.ts`:

```ts
export { investigate, buildRun, MODEL } from './agent.ts';
export { runTool, TOOL_DEFS } from './tools.ts';
export { SubmitGate } from './gate.ts';
export { costUsd } from './run.ts';
export type * from './run.ts';
```

- [ ] **Step 9: Type-check against the installed SDK**: `npx tsc --noEmit --allowImportingTsExtensions --module nodenext --target es2022 --strict --skipLibCheck packages/investigate/src/*.ts`

Fix what the compiler reports. Follow the SDK's real names for `toolRunner` params (`max_iterations`, `fallbacks`, `betas`) and for the async-iteration API; keep the `as never` casts only where the SDK type is too narrow for a valid field. If `fallbacks` is not in this SDK's types, keep it with the cast and confirm the first paid run does not 400. If it does, remove `fallbacks` and `betas`, and record that in the commit message.

- [ ] **Step 10: First paid smoke run (≈ $0.30–1)**, on the synthetic regression, with the user's key from their shell:

```powershell
node --input-type=module -e "import('./packages/investigate/src/index.ts').then(async m=>{const e=await import('./packages/trace-engine/src/index.ts');const r=e.analyzeTrace(e.parseTraceText(e.simulate(e.SCENARIOS.regression)));const run=await m.investigate({ctx:{name:'sample-regression',...r},onStep:s=>console.log(s.i,s.tool,s.ok)});console.log(JSON.stringify({stop:run.stopReason,usage:run.usage,cause:run.report?.cause,verdicts:run.report?.claims.map(c=>c.verdict.status)},null,1))})"
```

Expected:
- 4–15 steps;
- `stop: report_accepted`;
- `cause.threads` containing `4106:1` or `4106:2`;
- most verdicts `verified`;
- `usage.costUsd` printed.

Log the cost. If the run fails, use superpowers:systematic-debugging before changing anything.

- [ ] **Step 11: Commit** `git add packages/investigate pnpm-lock.yaml && git commit -m "Investigate: agent with trace-verified claims (Tool Runner, submit gate)"`

---

### Task 6: CLI `instant investigate`

**Files:**
- Modify: `packages/cli/src/main.ts` (usage text and a new `case 'investigate'` next to `compare`, ~line 141)
- Create: `packages/investigate/src/render.ts` (terminal + Markdown rendering of a run)
- Test: `packages/investigate/test/render.test.ts`

**Interfaces:**
- Consumes: `investigate`, `InvestigationRun`, the engine's `parseTraceText`/`analyzeTrace`, and the CLI's existing trace loading helper (read `packages/cli/src/main.ts:100-160` to reuse how `analyze` reads `.txt`/`.gz`).
- Produces: `renderRunText(run: InvestigationRun): string`, `renderRunMarkdown(run: InvestigationRun): string`.

- [ ] **Step 1: Failing test** `packages/investigate/test/render.test.ts`

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderRunText } from '../src/render.ts';
import type { InvestigationRun } from '../src/run.ts';

const run: InvestigationRun = {
  version: 1, id: 'x', trace: { name: 't', provenance: 'synthetic' }, baseline: null, model: 'claude-opus-5-5',
  startedAt: '2026-12-01T00:00:00Z', finishedAt: '2026-12-01T00:01:00Z', recorded: false, steps: [], stopReason: 'report_accepted',
  usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, costUsd: 0 },
  report: {
    summary: 'S', cause: { category: 'preemption', threads: ['4106:1'], statement: 'C' }, interpretation: ['I'], next_steps: ['N'], correctionRounds: 0,
    claims: [
      { statement: 'good', assertion: { type: 'unobserved', from: 0, to: 1, ns: 0 }, verdict: { status: 'verified', actual: 0 } },
      { statement: 'bad', assertion: { type: 'unobserved', from: 0, to: 1, ns: 5 }, verdict: { status: 'contradicted', actual: 0 } },
    ],
  },
};

test('text render marks each claim and labels the trace provenance', () => {
  const t = renderRunText(run);
  assert.match(t, /\[verified\] good/);
  assert.match(t, /\[CONTRADICTED\] bad \(trace says 0\)/);
  assert.match(t, /synthetic/);
});

test('a run without a report says so', () => {
  assert.match(renderRunText({ ...run, report: null, stopReason: 'tool_limit' }), /No report \(tool_limit\)/);
});
```

- [ ] **Step 2: Run, expect FAIL.**

- [ ] **Step 3: Implement `render.ts`**

```ts
import { fmtNs } from '../../trace-engine/src/index.ts';
import type { InvestigationRun } from './run.ts';

const tag = { verified: '[verified]', contradicted: '[CONTRADICTED]', unverifiable: '[unverifiable]' } as const;
const val = (v: unknown) => (typeof v === 'number' ? (Math.abs(v) >= 1000 ? fmtNs(v) : String(v)) : String(v));

export function renderRunText(run: InvestigationRun): string {
  const head = `Investigation of ${run.trace.name} (${run.trace.provenance})${run.baseline ? ` vs ${run.baseline.name}` : ''} — ${run.model}, ${run.steps.length} tool calls, $${run.usage.costUsd.toFixed(2)}`;
  if (!run.report) return `${head}\nNo report (${run.stopReason}).`;
  const r = run.report;
  return [
    head, '', r.summary, '',
    `Cause (${r.cause.category}${r.cause.threads.length ? `: ${r.cause.threads.join(', ')}` : ''}): ${r.cause.statement}`, '',
    'Claims, each recomputed from the trace:',
    ...r.claims.map((c) => `  ${tag[c.verdict.status]} ${c.statement}${c.verdict.status === 'contradicted' ? ` (trace says ${val(c.verdict.actual)})` : c.verdict.status === 'unverifiable' ? ` (${c.verdict.note})` : ''}`),
    ...(r.interpretation.length ? ['', 'Interpretation (not checked):', ...r.interpretation.map((x) => `  - ${x}`)] : []),
    ...(r.next_steps.length ? ['', 'Next steps:', ...r.next_steps.map((x) => `  - ${x}`)] : []),
  ].join('\n');
}

export function renderRunMarkdown(run: InvestigationRun): string {
  return '```\n' + renderRunText(run) + '\n```\n';
}
```

Export both from `src/index.ts`.

- [ ] **Step 4: Wire the CLI.** In `main.ts`:
- add `investigate <trace> [--baseline <trace>] [-o run.json] [--max-tool-calls N]` to the usage text;
- add a case that:
  1. loads the trace(s) with the existing loader;
  2. builds `{ name: basename, model, analysis, baseline }` (with `analyzeTrace` returning `{analysis, model}`);
  3. calls `investigate` with `onStep: (s) => process.stderr.write(`  ${s.i}. ${s.tool}${s.ok ? '' : ' (error)'}\n`)`;
  4. prints `renderRunText`, writes the JSON when `-o` is given, and exits `0` when `run.report` exists, `1` otherwise.

Wrap the call in:

```ts
      } catch (e) {
        if (e instanceof Anthropic.AuthenticationError) {
          console.error('No valid Anthropic credentials. Set ANTHROPIC_API_KEY in your shell, then retry.');
          process.exit(2);
        }
        throw e;
      }
```

Import `Anthropic` from `@anthropic-ai/sdk`, and add `"@critical-instant/investigate": "workspace:*"` and the same SDK version to `packages/cli/package.json`, then `pnpm install`.

Check the no-credentials path without spending, in a shell where the key is unset:

`$env:ANTHROPIC_API_KEY=''; node packages/cli/src/main.ts investigate examples/traces/synthetic-regression.txt`

Expected: the message above and exit code 2. Also confirm the CLI prints nothing else and writes no file. (An empty key yields an authentication error before any spend.)

- [ ] **Step 5: Run the tests**: `pnpm -s test`, all pass.

- [ ] **Step 6: Commit** `git commit -am "CLI: instant investigate"` (also add the new files).

---

### Task 7: API: window stats, recorded runs, live investigate

**Files:**
- Modify: `apps/api/src/server.ts` (route regex at ~line 255, the `spans` branch neighbourhood, a new `/api/investigations` route before the trace regex)
- Create: `examples/investigations/` (directory with a README line; runs are added in Task 9)
- Test: `apps/api/test/api.test.ts` (append)

**Interfaces:**
- Produces HTTP:
  - `GET /api/traces/:id/window?from&to` → `WindowStats`; 400 on a bad window.
  - `GET /api/investigations` → `{ items: { id, trace, baseline, model, startedAt, costUsd, recorded }[] }`.
  - `GET /api/investigations/:id` → `InvestigationRun`.
  - `POST /api/traces/:id/investigate?baseline=<id>` → `InvestigationRun`. Returns 403 `read-only` in read-only mode, and 503 `no-credentials` when `process.env.ANTHROPIC_API_KEY` is unset.
- Recorded runs are loaded from `examples/investigations/*.json` (with `recorded: true` forced) plus `<dataDir>/investigations/*.json`. Their `trace.name` is the API trace id (`qnx-regression`, `sample-regression`, …).

- [ ] **Step 1: Failing tests** (append; reuse the test file's existing app/server helper; read its first 40 lines for the helper name):

```ts
test('window endpoint returns per-thread state time', async () => {
  const r = await get('/api/traces/sample-regression/window?from=0&to=20000000');
  assert.equal(r.status, 200);
  assert.ok((await r.json()).threads.length > 0);
  assert.equal((await get('/api/traces/sample-regression/window?from=5&to=1')).status, 400);
});

test('investigations list is served and live runs are refused in read-only mode', async () => {
  const r = await get('/api/investigations');
  assert.equal(r.status, 200);
  assert.ok(Array.isArray((await r.json()).items));
  const p = await postReadOnly('/api/traces/sample-regression/investigate');
  assert.equal(p.status, 403);
});
```

If the helper file has no read-only app, add `postReadOnly` that builds `createApp({ readOnly: true, … })` the same way the existing helper builds its app.

- [ ] **Step 2: Run, expect FAIL.**

- [ ] **Step 3: Implement.**
- Extend the regex to `(timeline|report\.md|latency|raw|spans|window|investigate)`.
- `window`: `return send(res, 200, windowStats(model, Number(url.searchParams.get('from')), Number(url.searchParams.get('to'))))`. Wrap `QueryError` in `HttpError(400, 'bad-range', e.message)`.
- `investigate` (only `POST`; move the method check so POST reaches it):

```ts
        if (sub === 'investigate') {
          if (readOnly) throw new HttpError(403, 'read-only', 'This demo is read-only; recorded investigations are listed under /api/investigations');
          if (!process.env.ANTHROPIC_API_KEY) throw new HttpError(503, 'no-credentials', 'Set ANTHROPIC_API_KEY for the API process to run live investigations');
          const b = url.searchParams.get('baseline');
          const brec = b ? store.records.get(b) : undefined;
          const run = await investigate({ ctx: { name: rec.id, model, analysis: rec.analysis, baseline: brec ? { name: brec.id, model: getModel(store, brec.id), analysis: brec.analysis } : undefined } });
          mkdirSync(join(store.dir, 'investigations'), { recursive: true });
          writeFileSync(join(store.dir, 'investigations', `${run.id}.json`), JSON.stringify(run));
          return send(res, 200, run);
        }
```

- `/api/investigations` and `/api/investigations/:id`: read both directories on each request (small files). Sort by `startedAt` descending. Strip `steps` from list items. 404 if the id is unknown; validate the id against `/^[\w-]+$/` before any path join.
- Imports: `windowStats, QueryError` from the engine; `investigate` from `../../../packages/investigate/src/index.ts`; `mkdirSync`, `writeFileSync`, `readdirSync` from `node:fs`.
- Add the SDK and investigate workspace deps to `apps/api/package.json`; `pnpm install`.

- [ ] **Step 4: Run** `pnpm -s test`, all pass.

- [ ] **Step 5: Commit** `git commit -am "API: window stats, recorded and live investigations"` (add new files).

---

### Task 8: Web: Investigate view, and the A/B readout from the API

**Files:**
- Modify: `apps/web/src/api.ts` (types + calls)
- Create: `apps/web/src/views/Investigate.tsx`
- Modify: `apps/web/src/App.tsx` (nav link `Investigate`, key `I`, route `view === 'investigate'`, include in the trace-switch list at ~line 83)
- Modify: `apps/web/src/components/CursorReadout.tsx` (fetch `/window` instead of computing locally)
- Modify: `apps/web/src/styles.css` (investigate styles)

**Interfaces:**
- Consumes: the Task 7 endpoints; `Glyph`, `ProvBadge`, `fmtNs`, `fmtAt`, `go`, `useAsync` from `lib.tsx`.
- Produces: route `#/t/:id/investigate` and `#/t/:id/investigate?run=<runId>`.

- [ ] **Step 1: `api.ts` additions**

```ts
export interface WindowStats { from: number; to: number; durationNs: number; unobservedNs: number; threads: { key: string; label: string; prio: number | null; runNs: number; readyNs: number; ipcNs: number; otherNs: number }[]; cpus: { cpu: number; busyNs: number; top: { key: string; label: string; ns: number }[] }[] }
export interface Verdict { status: 'verified' | 'contradicted' | 'unverifiable'; actual?: number | string; note?: string }
export interface RunClaim { statement: string; assertion: Record<string, unknown> & { type: string; from?: number; to?: number; start?: number; ns?: number; thread?: string; victim?: string }; verdict: Verdict }
export interface InvestigationRun {
  version: 1; id: string; trace: { name: string; provenance: Provenance }; baseline: { name: string } | null; model: string; startedAt: string; finishedAt: string; recorded: boolean;
  steps: { i: number; tool: string; input: unknown; ok: boolean; window?: [number, number] }[];
  report: null | { summary: string; cause: { category: string; threads: string[]; statement: string }; claims: RunClaim[]; interpretation: string[]; next_steps: string[]; correctionRounds: number };
  stopReason: string; usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number; costUsd: number };
}
// in `api`:
  window: (id: string, from: number, to: number) => req<WindowStats>(`/api/traces/${encodeURIComponent(id)}/window?from=${Math.round(from)}&to=${Math.round(to)}`),
  investigations: () => req<{ items: Omit<InvestigationRun, 'steps'>[] }>('/api/investigations').then((r) => r.items),
  investigation: (id: string) => req<InvestigationRun>(`/api/investigations/${encodeURIComponent(id)}`),
  investigate: (id: string, baseline?: string) => req<InvestigationRun>(`/api/traces/${encodeURIComponent(id)}/investigate${baseline ? `?baseline=${encodeURIComponent(baseline)}` : ''}`, { method: 'POST' }),
```

- [ ] **Step 2: Rework `CursorReadout.tsx` onto `api.window`.**
- Replace `useCursorStats(data, cur, focus)` with `useCursorStats(traceId, cur, focus)`. It debounces 120 ms on cursor change, calls `api.window`, keeps the last result while loading, and maps the response:
  - `rows` ← `threads` (`run`/`ready`/`ipc`/`other` ← `runNs`/`readyNs`/`ipcNs`/`otherNs`; the `focus` thread is sorted first);
  - `cpus` ← `cpus` (`busy` ← `busyNs`, `top` ← `{label, ns}`);
  - `unobserved` ← `unobservedNs`;
  - `partial` ← `false`.
- Delete the local idle/parked filtering, which is now in the engine.
- Update the call site in `Timeline.tsx` to `useCursorStats(id, cur, focus)`.
- Verify in the browser: around the worst observed miss the readout still shows control RUNNING 4.53 ms, READY ≈ 314 µs, SEND/REPLY ≈ 97 µs.

- [ ] **Step 3: Create `views/Investigate.tsx`**

```tsx
import { useState } from 'react';
import { api } from '../api.ts';
import type { InvestigationRun, RunClaim } from '../api.ts';
import { ErrorBox, Glyph, Loading, ProvBadge, fmtNs, go, useAsync } from '../lib.tsx';

const ICON = { verified: 'ok', contradicted: 'fail', unverifiable: 'info' } as const;
const COLOR = { verified: 'var(--ok)', contradicted: 'var(--crit)', unverifiable: 'var(--muted)' } as const;
const TOOL_WORDS: Record<string, string> = {
  overview: 'Read the trace overview', finding: 'Opened a finding', span_instances: 'Listed span instances',
  window_stats: 'Measured a window', thread_states: 'Read thread states', thread_metrics: 'Read thread metrics', submit_report: 'Submitted the report',
};

function claimWindow(c: RunClaim): [number, number] | null {
  const a = c.assertion;
  if (typeof a.from === 'number' && typeof a.to === 'number') return [a.from, a.to];
  if (typeof a.start === 'number' && typeof a.ns === 'number' && a.type === 'span_duration') return [a.start, a.start + a.ns];
  return null;
}

export function Investigate({ id, q, readOnly }: { id: string; q: URLSearchParams; readOnly: boolean }) {
  const [list, reload] = useAsync(() => api.investigations(), [id]);
  const runs = list.status === 'ready' ? list.data.filter((r) => r.trace.name === id) : [];
  const runId = q.get('run') ?? runs[0]?.id;
  const [run] = useAsync(() => (runId ? api.investigation(runId) : Promise.resolve(null)), [runId]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<Error | null>(null);
  const open = (w: [number, number]) => {
    const pad = Math.max((w[1] - w[0]) * 0.3, 200_000);
    go(`/t/${encodeURIComponent(id)}/timeline?from=${Math.round(w[0] - pad)}&to=${Math.round(w[1] + pad)}&hl=${Math.round(w[0])},${Math.round(w[1])}`);
  };
  const start = async () => {
    setBusy(true); setErr(null);
    try { const r = await api.investigate(id); reload(); go(`/t/${encodeURIComponent(id)}/investigate?run=${r.id}`); }
    catch (e) { setErr(e as Error); } finally { setBusy(false); }
  };

  return (
    <div className="page fade-in" style={{ maxWidth: 1180 }}>
      <div className="page-head">
        <div>
          <h1>Investigate</h1>
          <p className="lead">Claude walks the trace with read-only tools and writes a cause report. Every factual claim carries a check that Critical Instant recomputes from the trace, so a wrong number is marked, not hidden.</p>
        </div>
        {!readOnly && <button className="btn btn-primary" disabled={busy} onClick={start}>{busy ? 'Investigating…' : 'Run an investigation'}</button>}
      </div>
      {err && <ErrorBox error={err as never} />}
      {list.status === 'loading' && <Loading label="Loading investigations" />}
      {list.status === 'ready' && runs.length === 0 && (
        <section className="card"><div className="card-body muted">No investigation of this trace yet.{readOnly ? ' This demo is read-only; recorded runs exist for the QNX regression capture and the synthetic regression.' : ''}</div></section>
      )}
      {runs.length > 1 && (
        <div className="seg" role="group" aria-label="Runs" style={{ marginBottom: 12 }}>
          {runs.map((r) => <button key={r.id} aria-pressed={r.id === runId} onClick={() => go(`/t/${encodeURIComponent(id)}/investigate?run=${r.id}`)}>{new Date(r.startedAt).toLocaleString()}</button>)}
        </div>
      )}
      {run.status === 'ready' && run.data && <RunView run={run.data} open={open} />}
    </div>
  );
}

function RunView({ run, open }: { run: InvestigationRun; open: (w: [number, number]) => void }) {
  const r = run.report;
  const count = (k: string) => r?.claims.filter((c) => c.verdict.status === k).length ?? 0;
  return (
    <div className="inv">
      <p className="muted inv-meta">
        {run.recorded ? 'Recorded run' : 'Live run'}, {run.model}, {new Date(run.startedAt).toLocaleDateString()} · {run.steps.length} tool calls · ${run.usage.costUsd.toFixed(2)} <ProvBadge p={run.trace.provenance} />
      </p>
      {!r && <section className="card"><div className="card-body">No report: the run ended with <span className="ledger">{run.stopReason}</span>.</div></section>}
      {r && (
        <section className="scope inv-report" aria-labelledby="inv-h">
          <h2 id="inv-h" className="inv-summary">{r.summary}</h2>
          <p className="inv-cause"><span className="tag tag-warn">{r.cause.category.replace('_', ' ')}</span> {r.cause.statement}</p>
          <div className="inv-tally ledger">
            <span style={{ color: COLOR.verified }}><Glyph name="ok" size={11} /> {count('verified')} verified</span>
            <span style={{ color: COLOR.contradicted }}><Glyph name="fail" size={11} /> {count('contradicted')} contradicted</span>
            <span className="muted"><Glyph name="info" size={10} /> {count('unverifiable')} unverifiable</span>
            {r.correctionRounds > 0 && <span className="muted">after {r.correctionRounds} correction round</span>}
          </div>
          <ol className="claims">
            {r.claims.map((c, i) => {
              const w = claimWindow(c);
              return (
                <li key={i} className={`claim claim-${c.verdict.status}`}>
                  <span className="claim-mark" style={{ color: COLOR[c.verdict.status] }} title={c.verdict.status}><Glyph name={ICON[c.verdict.status]} size={12} /></span>
                  <span className="claim-text">
                    <span className={c.verdict.status === 'contradicted' ? 'struck' : undefined}>{c.statement}</span>
                    {c.verdict.status === 'contradicted' && <span className="claim-note">Trace says {typeof c.verdict.actual === 'number' ? fmtNs(c.verdict.actual) : String(c.verdict.actual)}</span>}
                    {c.verdict.status === 'unverifiable' && <span className="claim-note">Not checkable: {c.verdict.note}</span>}
                  </span>
                  {w && <button className="btn btn-ghost claim-open" onClick={() => open(w)}>Open window</button>}
                </li>
              );
            })}
          </ol>
          {r.interpretation.length > 0 && (<><h3 className="ab-sub">Interpretation, not checked</h3><ul className="inv-list">{r.interpretation.map((x, i) => <li key={i}>{x}</li>)}</ul></>)}
          {r.next_steps.length > 0 && (<><h3 className="ab-sub">Next steps</h3><ul className="inv-list">{r.next_steps.map((x, i) => <li key={i}>{x}</li>)}</ul></>)}
        </section>
      )}
      <section className="card" style={{ marginTop: 16 }} aria-labelledby="steps-h">
        <div className="card-head"><h2 id="steps-h">How it got there</h2></div>
        <ol className="card-body inv-steps">
          {run.steps.map((s) => (
            <li key={s.i}>
              <span className="ledger muted">{s.i}</span> {TOOL_WORDS[s.tool] ?? s.tool}{!s.ok && <span className="muted"> (error, retried)</span>}
              {s.window && <> <button className="btn btn-ghost claim-open" onClick={() => open(s.window!)}>{fmtNs(s.window[0])} to {fmtNs(s.window[1])}</button></>}
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
```

`App.tsx`:
- add `{traceId && link(`t/${tid}/investigate`, 'Investigate', view === 'investigate', 'I')}` after Threads;
- add `i: 'investigate'` to the key map;
- add `'investigate'` to the trace-switch list;
- render `{view === 'investigate' && traceId && <Investigate id={traceId} q={route.q} readOnly={readOnly} />}`.

- [ ] **Step 4: Styles** (append to `styles.css`, before `/* segmented control and small tags */`)

```css
/* Investigate */
.inv-meta { font-size: 13px; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin: 0 0 12px; }
.inv-summary { font: 600 20px/1.3 var(--font-display); margin: 0; max-width: 70ch; text-wrap: balance; }
.inv-cause { margin: 10px 0 0; color: var(--ink-2); max-width: 80ch; }
.inv-tally { display: flex; gap: 18px; flex-wrap: wrap; font-size: 13px; margin: 14px 0 6px; }
.claims { list-style: none; padding: 0; margin: 8px 0 0; display: grid; gap: 2px; }
.claim { display: grid; grid-template-columns: 22px minmax(0, 1fr) auto; gap: 8px; align-items: start; padding: 8px 6px; border-top: 1px solid var(--line); }
.claim-mark { padding-top: 2px; }
.claim-text { min-width: 0; overflow-wrap: anywhere; }
.claim-note { display: block; font-size: 12px; color: var(--muted); margin-top: 2px; font-family: var(--font-ledger); }
.claim-contradicted .claim-note { color: var(--crit); }
.struck { text-decoration: line-through; text-decoration-color: var(--crit); color: var(--ink-2); }
.claim-open { height: 26px; font-size: 12px; }
.inv-list { margin: 0; padding-left: 18px; color: var(--ink-2); font-size: 14px; display: grid; gap: 4px; max-width: 86ch; }
.inv-steps { list-style: none; margin: 0; display: grid; gap: 4px; font-size: 13px; }
```

- [ ] **Step 5: Build and check in the browser.**
- `npx tsc -p apps/web && pnpm -s build:web`;
- `preview_start` "instant";
- open `#/t/sample-regression/investigate`: empty state until Task 9;
- check the A/B readout numbers on the timeline (Step 2);
- screenshot at 1440 and 375 (no horizontal scroll).

- [ ] **Step 6: Commit** `git commit -am "Web: Investigate view; A/B readout uses the engine's window stats"` (add the new file).

---

### Task 9: Evaluation on ground-truth scenarios + recorded runs (paid, ≤ ~$12)

**Files:**
- Create: `scripts/eval-investigate.ts`
- Create: `docs/evidence/INVESTIGATE_EVAL.md` (generated, then annotated)
- Create: `examples/investigations/*.json` (recorded runs)

**Interfaces:**
- Consumes: `simulate`, `SCENARIOS`, `analyzeTrace`, `parseTraceText`, `investigate`, `renderRunText`.

- [ ] **Step 1: Write the script** `scripts/eval-investigate.ts`

```ts
import { mkdirSync, writeFileSync } from 'node:fs';
import { analyzeTrace, parseTraceText, simulate, SCENARIOS } from '../packages/trace-engine/src/index.ts';
import type { ScenarioSpec } from '../packages/trace-engine/src/index.ts';
import { investigate } from '../packages/investigate/src/index.ts';
import type { InvestigationRun } from '../packages/investigate/src/index.ts';

type Fault = 'none' | 'hog' | 'slowServer' | 'irqStorm';
const EXPECT: Record<Fault, { category: string; threadPrefix: string | null }> = {
  none: { category: 'none', threadPrefix: null },
  hog: { category: 'preemption', threadPrefix: '4106:' },
  slowServer: { category: 'ipc_server', threadPrefix: '4102:' },
  irqStorm: { category: 'interrupt', threadPrefix: null },
};
const SEEDS = [7, 11];
const FAULTS: Fault[] = ['none', 'hog', 'slowServer', 'irqStorm'];
const BUDGET_USD = Number(process.env.EVAL_BUDGET_USD ?? '10');

const load = (spec: ScenarioSpec) => analyzeTrace(parseTraceText(simulate(spec)));
const out = 'examples/investigations/eval';
mkdirSync(out, { recursive: true });
const rows: string[] = [];
let spent = 0;
for (const seed of SEEDS) for (const fault of FAULTS) {
  if (spent >= BUDGET_USD) { rows.push(`| ${seed} | ${fault} | skipped (budget) | | | | |`); continue; }
  const baseSpec = { ...SCENARIOS.baseline, seed, name: `baseline-s${seed}` };
  const candSpec = { ...SCENARIOS.baseline, seed, name: `${fault}-s${seed}`, faults: fault === 'none' ? {} : { [fault]: true } };
  const b = load(baseSpec), c = load(candSpec);
  const run: InvestigationRun = await investigate({ ctx: { name: candSpec.name, ...c, baseline: { name: baseSpec.name, ...b } } });
  spent += run.usage.costUsd;
  writeFileSync(`${out}/${candSpec.name}.json`, JSON.stringify({ ...run, recorded: true }, null, 1));
  const exp = EXPECT[fault];
  const got = run.report?.cause;
  const catOk = got?.category === exp.category;
  const thrOk = exp.threadPrefix === null || (got?.threads ?? []).some((t) => t.startsWith(exp.threadPrefix!));
  const v = (k: string) => run.report?.claims.filter((x) => x.verdict.status === k).length ?? 0;
  rows.push(`| ${seed} | ${fault} | ${got ? `${got.category} ${got.threads.join(' ')}` : `no report (${run.stopReason})`} | ${catOk && thrOk ? 'correct' : 'wrong'} | ${v('verified')}/${v('contradicted')}/${v('unverifiable')} | ${run.report?.correctionRounds ?? '-'} | $${run.usage.costUsd.toFixed(2)} |`);
  console.log(rows.at(-1));
}
const correct = rows.filter((r) => r.includes('| correct |')).length;
const ran = rows.filter((r) => !r.includes('skipped')).length;
writeFileSync('docs/evidence/INVESTIGATE_EVAL.md', `# Evaluation: instant investigate on ground-truth scenarios

Generated by \`node scripts/eval-investigate.ts\` on ${new Date().toISOString().slice(0, 10)} with claude-opus-5-5.
Each candidate is the simulator's healthy system with one injected fault (or none), investigated against the same seed without the fault.
Grading is deterministic: the report's cause category must match the injected fault, and for preemption / IPC faults its culprit threads must include the injected process.

**Result: ${correct} of ${ran} correct.** Total spend: $${spent.toFixed(2)}.

| Seed | Injected fault | Reported cause | Grade | Claims verified/contradicted/unverifiable | Correction rounds | Cost |
|---|---|---|---|---|---|---|
${rows.join('\n')}

Runs: \`examples/investigations/eval/\`. These are simulated traces, labelled synthetic; they test the method against a known answer, not QNX itself.
`);
console.log(`correct ${correct}/${ran}, spent $${spent.toFixed(2)}`);
```

- [ ] **Step 2: Dry check without spending.**
- In a shell with `ANTHROPIC_API_KEY` empty, run `node scripts/eval-investigate.ts`. Expected: an authentication error on the first scenario and no files beyond the empty directory. Delete `examples/investigations/eval` afterwards if empty.
- Also check that each `none`/`irqStorm` candidate actually differs from its baseline in misses: a quick `node -e` printing `violations` per scenario. If `irqStorm` alone produces no extra misses for a seed, keep the row anyway: the correct answer is then `none`. Set `EXPECT.irqStorm` accordingly **before** running, and write that choice into the doc header by hand.

- [ ] **Step 3: Ask the user, then run (≈ $5–8).** Tell the user the estimate from the Task 5 smoke cost × 8. After their yes: `$env:EVAL_BUDGET_USD='10'; node scripts/eval-investigate.ts`. Report the exact result line, good or bad. Do not rerun scenarios to improve the score.

- [ ] **Step 4: Recorded runs on the real traces (≈ $1–2).**
- Run the CLI on `examples/traces/qnx80-vbox-regression.txt.gz --baseline examples/traces/qnx80-vbox-baseline.txt.gz -o examples/investigations/qnx-regression.json`. Then edit the JSON: `trace.name` → `qnx-regression`, `baseline.name` → `qnx-baseline`, `recorded` → `true`.
- Run once on `examples/traces/synthetic-regression.txt` the same way → `examples/investigations/sample-regression.json` with `trace.name: sample-regression`.
- Append both runs' costs to the eval doc's spend line.

- [ ] **Step 5: Verify in the browser.** `#/t/qnx-regression/investigate` shows the recorded run: claim verdict glyphs, struck-through contradicted claims if any, and steps whose windows open the timeline with A/B cursors around them.

- [ ] **Step 6: Commit** `git add scripts docs/evidence/INVESTIGATE_EVAL.md examples/investigations && git commit -m "Investigate: ground-truth evaluation and recorded runs"`

---

### Task 10: Docs, submission text, deploy

**Files:**
- Modify: `README.md` (new "Investigate" section: what it does, the verifier, the eval result line, how to run, cost per run)
- Modify: `docs/DEVPOST.md` ("What it does", "How we built it", "Accomplishments": add the eval number exactly as measured; "AI tools used" stays Claude Code, plus Claude API in the product)
- Modify: `apps/web/src/views/Home.tsx` (fourth process step text mentions Investigate only if the recorded run exists)

- [ ] **Step 1: Write the README section** with the real numbers from `INVESTIGATE_EVAL.md` and one excerpt of `renderRunText` from the recorded QNX run. Avoid "accurate", "never wrong" and similar. State: "N of M ground-truth scenarios correct; K claims contradicted across all runs".

- [ ] **Step 2: Update DEVPOST.md** to match. Re-read every number against the evidence files.

- [ ] **Step 3: Full check.** Run `pnpm -s test` and `npx tsc -p apps/web && pnpm -s build:web`, then do a browser pass of Home, Investigate, Timeline A/B and Gate at 1440 and 375.

- [ ] **Step 4: Commit and push** `git commit -am "Docs: Investigate in README and Devpost text" && git push origin main`

- [ ] **Step 5: Redeploy the VPS demo (read-only).**
- `git archive HEAD | ssh horagon-vps 'cd ~/critical-instant && tar -xf -'`;
- `pnpm install --frozen-lockfile`, then `pnpm -s build:web`;
- restart with `tmux respawn-pane -k -t critical-instant "<same command as before>"`, never kill-session. Run `tmux ls` before and after.

Verify:
- `curl -s 127.0.0.1:8787/api/investigations` lists the recorded runs;
- `POST …/investigate` returns 403.

No API key goes to the VPS.
