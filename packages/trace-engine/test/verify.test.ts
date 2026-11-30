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
  assert.equal(verifyAssertion(ctx, { type: 'state_time', thread: '794651:3', state: 'RUNNING', from: 9e12, to: 9.1e12, ns: 0 }).status, 'unverifiable');
});

test('span facts: duration of the instance at a start, counts are exact', () => {
  const s = reg.model.spans.find((x) => x.name === 'control_cycle' && x.start >= A - 1 && x.start <= A + 1)!;
  assert.ok(s, 'a control_cycle instance starts at A');
  assert.equal(verifyAssertion(ctx, { type: 'span_duration', span: 'control_cycle', start: s.start, ns: s.duration }).status, 'verified');
  assert.equal(verifyAssertion(ctx, { type: 'span_count', span: 'control_cycle', field: 'violations', value: 416 }).status, 'verified');
  assert.equal(verifyAssertion(ctx, { type: 'span_count', span: 'control_cycle', field: 'violations', value: 415 }).status, 'contradicted');
});

test('metric_delta checks against the baseline comparison', () => {
  const claim = { type: 'metric_delta' as const, metric: 'budget violation rate', baseline: 7.04, candidate: 14.1 };
  assert.equal(verifyAssertion(ctx, { ...claim, subject: 'span control_cycle' }).status, 'verified');
  assert.equal(verifyAssertion(ctx, { ...claim, subject: 'control_cycle' }).status, 'verified');
  assert.equal(verifyAssertion(ctx, { ...claim, subject: 'control_cycle', candidate: 30 }).status, 'contradicted');
  assert.equal(verifyAssertion({ ...ctx, baseline: undefined }, { ...claim, subject: 'control_cycle' }).status, 'unverifiable');
});

test('ready_latency and cpu_share recompute from the analysis and the run slices', () => {
  const t = reg.analysis.threads.find((x) => x.key === '794651:3')!;
  assert.equal(verifyAssertion(ctx, { type: 'ready_latency', thread: '794651:3', percentile: 'p99', ns: t.readyLatency.p99 }).status, 'verified');
  assert.equal(verifyAssertion(ctx, { type: 'ready_latency', thread: '794651:3', percentile: 'p99', ns: t.readyLatency.p99 * 2 }).status, 'contradicted');
  assert.equal(verifyAssertion(ctx, { type: 'cpu_share', thread: '794651:3', cpu: 99, from: A, to: B, ns: 0 }).status, 'unverifiable');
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
