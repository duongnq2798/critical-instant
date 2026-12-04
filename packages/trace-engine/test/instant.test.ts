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
  assert.deepEqual(parsePick('at:3163516'), { at: 3163516 });
  for (const bad of ['at:', 'at: 5', 'at:5 ', 'at:0x10', 'at:1e3', 'at:+5', 'at:5.'])
    assert.equal(parsePick(bad), 'contention', bad);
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

const synBase = analyzeTrace(parseTraceText(readFileSync(new URL('../../../examples/traces/synthetic-baseline.txt', import.meta.url), 'utf8')));

test('a named span with no fully observed miss keeps its span and its whole sky (longest fully observed run)', () => {
  const sc = criticalInstant(synBase.model, { span: 'control_cycle' })!;
  assert.equal(sc.span.name, 'control_cycle');
  assert.equal(sc.span.budgetNs, 400_000);
  assert.equal(sc.pick.rule, 'longest');
  assert.equal(sc.sky.length, sc.totals.instances);
  assert.equal(sc.totals.misses, 0);
  const longest = synBase.model.spans.filter((s) => s.name === 'control_cycle').reduce((p, q) => (q.duration > p.duration ? q : p));
  near(sc.instance.durationNs, longest.duration, 1, 'longest run');
  assert.match(sc.pick.text, /No run of control_cycle missed its 400 µs budget in fully observed time/);
  assert.doesNotMatch(sc.pick.text, /No span with a budget/);
});

test('a named span without a budget shows its longest fully observed run and says it has no budget', () => {
  const name = [...new Set(reg.model.spans.map((s) => s.name))].find((n) => !reg.model.budgets.has(n))!;
  assert.ok(name, 'the capture has a span without a budget');
  const sc = criticalInstant(reg.model, { span: name })!;
  assert.equal(sc.span.name, name);
  assert.equal(sc.span.budgetNs, null);
  assert.equal(sc.sky.length, reg.model.spans.filter((s) => s.name === name).length);
  assert.match(sc.pick.text, new RegExp(`${name} has no budget`));
  assert.doesNotMatch(sc.pick.text, /No span with a budget/);
});

test('the default span is one with fully observed misses, ahead of one whose misses are all unobserved', () => {
  // control_cycle keeps only runs that overlap unobserved time (all its misses unobserved); load gets a budget
  // that only its longest fully observed run misses
  const load = [...new Set(reg.model.spans.map((s) => s.name))].find((n) => !reg.model.budgets.has(n))!;
  const loads = reg.model.spans.filter((s) => s.name === load);
  const obs = loads.filter((s) => gapOverlap(reg.model, s.start, s.end) === 0).sort((p, q) => q.duration - p.duration);
  const budget = obs[0].duration - 1;
  const spans = reg.model.spans.filter((s) => s.name !== 'control_cycle' || gapOverlap(reg.model, s.start, s.end) > 0);
  const m: TraceModel = { ...reg.model, spans, budgets: new Map([['control_cycle', 400_000], [load, budget]]) };
  const ccMiss = spans.filter((s) => s.name === 'control_cycle' && s.duration > 400_000).length;
  const loadMiss = loads.filter((s) => s.duration > budget).length;
  assert.ok(ccMiss > loadMiss && loadMiss >= 1, `setup: control_cycle ${ccMiss} misses (all unobserved) vs ${load} ${loadMiss}`);
  const sc = criticalInstant(m)!;
  assert.equal(sc.span.name, load);
  assert.equal(sc.pick.rule, 'contention');
});

test('pick=at outside every instance names the nearest one and how far it is', () => {
  const sc = criticalInstant(reg.model, { pick: { at: reg.model.start } })!;
  assert.equal(sc.pick.rule, 'at');
  assert.doesNotMatch(sc.pick.text, /at the chosen time\./);
  assert.match(sc.pick.text, /No run of control_cycle contains the chosen time; this is the nearest, which starts [\d,.]+ ms after it\./);
  // nearest by edge distance: a time just after an instance ends resolves to that instance, not the next one
  const cc = reg.model.spans.filter((s) => s.name === 'control_cycle').sort((p, q) => p.start - q.start);
  const i = cc.findIndex((s, k) => k + 1 < cc.length && cc[k + 1].start - s.end > 1_000_000);
  const after = criticalInstant(reg.model, { pick: { at: cc[i].end + 10_000 } })!;
  assert.equal(after.instance.start, cc[i].start);
  assert.match(after.pick.text, /which ended [\d,.]+ ms before it\./);
});

test('pick=at with no budget miss anywhere still uses the time when a span covers it', () => {
  const run = synBase.model.spans.find((s) => s.name === 'control_cycle')!;
  const sc = criticalInstant(synBase.model, { pick: { at: run.start + 1 } })!;
  assert.equal(sc.pick.rule, 'at');
  assert.equal(sc.span.name, 'control_cycle');
  assert.equal(sc.instance.start, run.start);
});

test('no contender at or above the victim priority: the text says so instead of "0 … had all of them"', () => {
  const threads = new Map([...reg.model.threads].map(([k, t]) => [k, k === '794651:3' ? { ...t, prio: 255 } : t]));
  const sc = criticalInstant({ ...reg.model, threads })!;
  assert.equal(sc.pick.count, 0);
  assert.equal(sc.totals.sameContenders, 0);
  assert.doesNotMatch(sc.pick.text, /had all of them/);
  assert.match(sc.pick.text, /No application thread at or above control's priority ran while it waited/);
});

test('a timing-budget finding names its span, so its links can open that span', () => {
  const f = reg.analysis.findings.find((x) => x.rule === 'timing-budget')!;
  assert.equal(f.metrics.span, 'control_cycle');
});
