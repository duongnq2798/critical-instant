import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { analyzeTrace, criticalInstant, parsePick, parseTraceText, QueryError } from '../src/index.ts';
import { gapOverlap } from '../src/model.ts';
import type { TraceModel } from '../src/index.ts';

const load = (f: string) => analyzeTrace(parseTraceText(gunzipSync(readFileSync(new URL(`../../../examples/traces/${f}`, import.meta.url))).toString('utf8')));
const reg = load('qnx80-vbox-regression.txt.gz');
const base = load('qnx80-vbox-baseline.txt.gz');
const near = (actual: number, expected: number, tol: number, what: string) => assert.ok(Math.abs(actual - expected) <= tol, `${what}: ${actual} vs ${expected}`);

test('contention rule on the real regression capture picks the 3,555 µs miss where sensor, load1 and load2 ran', () => {
  const sc = criticalInstant(reg.model, { baseline: base.model })!;
  assert.equal(sc.pick.rule, 'contention');
  assert.equal(sc.pick.count, 3);
  assert.equal(sc.span.name, 'control_cycle');
  assert.equal(sc.span.victim, '794651:3');
  assert.equal(sc.span.budgetNs, 400_000);
  near(sc.instance.start, 2_403_792_931.83, 1, 'instance start');
  near(sc.instance.durationNs, 3_555_134.88, 1, 'instance duration');
  near(sc.readyNs, 2_108_776.28, 1_000, 'victim READY ns');
  assert.equal(sc.totals.instances, 2950);
  assert.equal(sc.totals.misses, 416);
  assert.equal(sc.totals.observedMisses, 407);
  assert.equal(sc.totals.sameContenders, 24); // every miss where sensor, load1 and load2 each ran at least once while control was READY
  const led = new Map(sc.ledger.map((r) => [r.key, r.ns]));
  const expected: [string, number][] = [['794651:2', 1_375_400], ['794651:5', 835_100], ['794651:4', 598_400], ['1:5', 105_100], ['1:6', 70_800], ['1:1', 1_047_000]];
  for (const [k, ns] of expected) near(led.get(k) ?? -1, ns, 1_000, `ledger ${k}`);
  const th = new Map(sc.threads.map((t) => [t.key, t]));
  assert.equal(th.get('794651:4')!.inBaseline, false);
  assert.equal(th.get('794651:5')!.inBaseline, false);
  assert.equal(th.get('794651:2')!.inBaseline, true);
  assert.equal(th.get('1:5')!.kernel, true);
  assert.equal(th.get('1:1')!.idle, true);
  assert.equal(sc.sky.length, 2950);
  assert.ok(sc.gaps.length > 0);
  assert.ok(sc.windowNs[0] < 0 && sc.windowNs[1] > sc.instance.durationNs);
  assert.match(sc.pick.text, /3 \(load1, load2, sensor\)/);
});

test('pick=longest returns the longest fully observed miss; pick=at returns the instance containing that time', () => {
  near(criticalInstant(reg.model, { pick: 'longest' })!.instance.durationNs, 4_942_712.35, 1, 'longest');
  const at = criticalInstant(reg.model, { pick: { at: 2_403_792_931.83 + 1_000 } })!;
  assert.equal(at.pick.rule, 'at');
  near(at.instance.start, 2_403_792_931.83, 1, 'at start');
  // between instances: the nearest instance by start
  const gap = criticalInstant(reg.model, { pick: { at: 2_403_792_931.83 - 1 } })!;
  near(gap.instance.start, 2_403_792_931.83, 1, 'nearest');
});

test('parsePick reads the URL form', () => {
  assert.equal(parsePick(undefined), 'contention');
  assert.equal(parsePick('longest'), 'longest');
  assert.deepEqual(parsePick('at:12.5'), { at: 12.5 });
  assert.equal(parsePick('at:nope'), 'contention');
});

test('the baseline compared with itself has no new thread', () => {
  const sc = criticalInstant(base.model, { baseline: base.model })!;
  assert.ok(sc.threads.every((t) => t.inBaseline !== false), 'no thread marked new');
});

test('fallback when no budget: the longest READY wait of the highest-priority waiting thread', () => {
  const m: TraceModel = { ...reg.model, budgets: new Map() };
  const sc = criticalInstant(m)!;
  assert.equal(sc.pick.rule, 'ready-latency');
  assert.equal(sc.span.name, null);
  assert.equal(sc.span.budgetNs, null);
  assert.deepEqual(sc.sky, []);
  assert.ok(sc.readyNs > 0);
  assert.match(sc.pick.text, /longest wait for a CPU/);
});

test('no READY time anywhere: null', () => {
  const threads = new Map([...reg.model.threads].map(([k, t]) => [k, { ...t, intervals: t.intervals.filter((i) => i.state !== 'READY') }]));
  assert.equal(criticalInstant({ ...reg.model, threads, spans: [], budgets: new Map() }), null);
});

test('an unknown span is a QueryError that lists the spans', () => {
  assert.throws(() => criticalInstant(reg.model, { span: 'nope' }), (e: unknown) => e instanceof QueryError && /control_cycle/.test((e as Error).message));
});

test('threads that share a name are told apart by thread id in the pick text', () => {
  const syn = analyzeTrace(parseTraceText(readFileSync(new URL('../../../examples/traces/synthetic-regression.txt', import.meta.url), 'utf8')));
  const sc = criticalInstant(syn.model)!;
  const m = /: \d+ \(([^)]*)\)/.exec(sc.pick.text);
  assert.ok(m, sc.pick.text);
  const names = m[1].split(', ');
  assert.equal(new Set(names).size, names.length, sc.pick.text);
});

test('an instance picked by time that overlaps unobserved time says so', () => {
  const b = reg.model.budgets.get('control_cycle')!;
  const gappy = reg.model.spans.find((s) => s.name === 'control_cycle' && s.duration > b && gapOverlap(reg.model, s.start, s.end) > 0)!;
  const sc = criticalInstant(reg.model, { pick: { at: gappy.start } })!;
  assert.equal(sc.instance.start, gappy.start);
  assert.ok(sc.unobservedNs > 0);
  assert.match(sc.pick.text, /no events on any CPU/);
  assert.equal(criticalInstant(reg.model)!.unobservedNs, 0);
});
