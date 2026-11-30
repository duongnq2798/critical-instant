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

// Final-review fixes (C1, C2, I1, window and input checks).
const W0 = 3837122546, W1 = 3943261628; // worst control_cycle instance: 106.14 ms, 96.81 ms of it unobserved

test('C1: unobserved time is never credited to a thread', () => {
  const observed = (W1 - W0) - reg.model.gaps.reduce((t, g) => t + Math.max(0, Math.min(g.end, W1) - Math.max(g.start, W0)), 0);
  const v = verifyAssertion(ctx, { type: 'state_time', thread: '794651:2', state: 'RUNNING', from: W0, to: W1, ns: 105_600_000 });
  assert.equal(v.status, 'contradicted', JSON.stringify(v));
  assert.ok((v.actual as number) <= observed, `${v.actual} > observed ${observed}`);
});

test('C2: a lower-priority thread cannot be verified as the preemptor', () => {
  const syn = analyzeTrace(parseTraceText(simulate(SCENARIOS.regression)));
  const sctx: QueryContext = { name: 'syn', ...syn };
  const end = syn.model.end;
  for (const low of ['4104:1', '4105:1', '4103:1', '4102:1']) {
    const v = verifyAssertion(sctx, { type: 'preempted_by', victim: '4101:1', culprit: low, from: 0, to: end });
    assert.equal(v.status, 'contradicted', `${low}: ${JSON.stringify(v)}`);
  }
  assert.equal(verifyAssertion(sctx, { type: 'preempted_by', victim: '4101:1', culprit: '4106:1', from: 0, to: end }).status, 'verified');
});

test('I1: state_time counts threads the readout hides (OTHER time, parked threads)', () => {
  const syn = analyzeTrace(parseTraceText(simulate(SCENARIOS.regression)));
  const sctx: QueryContext = { name: 'syn', ...syn };
  const a = 1_000_000, b = 2_000_000;
  let other = 0;
  for (const i of syn.model.threads.get('4106:1')!.intervals) {
    if (!['RUNNING', 'READY', 'SEND', 'REPLY'].includes(i.state)) other += Math.max(0, Math.min(i.end, b) - Math.max(i.start, a));
  }
  assert.ok(other > 0, 'fixture: camera worker has OTHER time in the window');
  assert.equal(verifyAssertion(sctx, { type: 'state_time', thread: '4106:1', state: 'OTHER', from: a, to: b, ns: other }).status, 'verified');
});

test('windows outside the trace and malformed fields are unverifiable, not contradicted', () => {
  const past = reg.model.end + 1e9;
  assert.equal(verifyAssertion(ctx, { type: 'unobserved', from: past, to: past + 1e6, ns: 0 }).status, 'unverifiable');
  assert.equal(verifyAssertion(ctx, { type: 'preempted_by', victim: '794651:3', culprit: '794651:2', from: past, to: past + 1e6 }).status, 'unverifiable');
  assert.equal(verifyAssertion(ctx, { type: 'state_time', thread: '794651:3', state: 'BOGUS' as never, from: A, to: B, ns: 1 }).status, 'unverifiable');
  assert.equal(verifyAssertion(ctx, { type: 'cpu_share', thread: '794651:3', cpu: 0, from: A, to: B } as never).status, 'unverifiable');
  assert.equal(verifyAssertion(ctx, { type: 'span_count', span: 'control_cycle', field: 'nope' as never, value: 416 }).status, 'unverifiable');
});

test('SMP: a higher-priority thread that took the victim\'s CPU is verified even if the victim resumes on another CPU', () => {
  const base = { ...SCENARIOS.baseline, seed: 7, name: 'b' };
  const t = analyzeTrace(parseTraceText(simulate({ ...base, name: 'hog-s7', faults: { hog: true } })));
  const ctx: QueryContext = { name: 'hog-s7', ...t };
  // motor_ctrl READY 37.307-38.012 ms after 4106:2 took CPU 1; it resumed on CPU 0 when 4106:1 finished.
  const v = verifyAssertion(ctx, { type: 'preempted_by', victim: '4101:1', culprit: '4106:2', from: 37307001, to: 38012001 });
  assert.equal(v.status, 'verified', JSON.stringify(v));
});
