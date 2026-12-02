import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { analyzeTrace, parseTraceText, simulate, SCENARIOS } from '../../trace-engine/src/index.ts';
import type { QueryContext } from '../../trace-engine/src/index.ts';
import { runTool, TOOL_DEFS } from '../src/tools.ts';
import { SubmitGate } from '../src/gate.ts';
import { costUsd } from '../src/run.ts';
import { buildRun } from '../src/agent.ts';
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
  assert.equal(runTool(ctx, 'thread_metrics', { thread: 'ghost' }).ok, false);
  const w = runTool(ctx, 'window_stats', { from_ns: 0, to_ns: 20_000_000 });
  assert.equal(w.ok, true);
  assert.deepEqual(w.window, [0, 20_000_000]);
});

test('message_pairs: exact client -> server pairs from COMM events, filterable by thread', () => {
  const none = JSON.parse(runTool(ctx, 'message_pairs', {}).content);
  assert.deepEqual(none.pairs, []);
  assert.match(none.note, /COMM/);
  const txt = readFileSync(new URL('../../../examples/traces/qnx80-vbox-excerpt.txt', import.meta.url), 'utf8');
  const real: QueryContext = { name: 'excerpt', ...analyzeTrace(parseTraceText(txt)) };
  const all = JSON.parse(runTool(real, 'message_pairs', {}).content);
  assert.ok(all.pairs.length > 0);
  assert.ok(Array.isArray(all.chains), 'multi-hop chains are returned with the pairs');
  const ctl = all.pairs.find((p: { clientLabel: string }) => p.clientLabel.startsWith('instant-demo/control'));
  assert.ok(ctl && ctl.serverLabel.startsWith('instant-demo/sensor') && ctl.count > 0 && ctl.roundTrip.p99 > 0);
  const only = JSON.parse(runTool(real, 'message_pairs', { thread: ctl.server }).content);
  assert.ok(only.pairs.length > 0 && only.pairs.every((p: { client: string; server: string }) => p.client === ctl.server || p.server === ctl.server));
  assert.equal(runTool(real, 'message_pairs', { thread: 'ghost' }).ok, false);
  // an analysis stored by a version before pairing has no ipc field: say so instead of "no pairs"
  const { ipc: _drop, ...older } = real.analysis;
  const old = JSON.parse(runTool({ ...real, analysis: older as typeof real.analysis }, 'message_pairs', {}).content);
  assert.deepEqual(old.pairs, []);
  assert.match(old.note, /older version/);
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

test('gate: all-verified report is accepted at once; malformed report is refused', () => {
  const g = new SubmitGate(ctx);
  assert.equal(g.submit({ summary: 'x' } as never).accepted, false);
  assert.equal(g.submit(report(vio)).accepted, true);
  assert.equal(g.final!.claims[0].verdict.status, 'verified');
});

test('cost uses Opus 5.5 rates', () => {
  assert.equal(costUsd({ inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadTokens: 0 }), 24);
});

test('a run that never submits is saved with report null and the reason', () => {
  const steps = Array.from({ length: 20 }, (_, i) => ({ i: i + 1, tool: 'window_stats', input: {}, ok: true }));
  const u = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
  const capped = buildRun({ ctx, gate: new SubmitGate(ctx), steps, usage: u, startedAt: '', lastStopReason: 'tool_use', maxToolCalls: 20 });
  assert.equal(capped.report, null);
  assert.equal(capped.stopReason, 'tool_limit');
  const ended = buildRun({ ctx, gate: new SubmitGate(ctx), steps: steps.slice(0, 3), usage: u, startedAt: '', lastStopReason: 'end_turn', maxToolCalls: 20 });
  assert.equal(ended.stopReason, 'end_turn');
});

test('I2: malformed reports are refused in full and do not use up the correction round', () => {
  const g = new SubmitGate(ctx);
  const good = report(vio + 3);
  const bad: unknown[] = [
    { ...good, claims: [null] },
    { ...good, claims: [{ statement: 5, assertion: good.claims[0].assertion }] },
    { ...good, claims: [{ statement: 'x' }] },
    { ...good, cause: { category: 'aliens', threads: [], statement: 'c' } },
    { ...good, cause: { category: 'preemption', threads: 'x', statement: 'c' } },
    { ...good, interpretation: 'x' },
    { ...good, next_steps: [1] },
  ];
  for (const b of bad) {
    const r = g.submit(b as ReportInput);
    assert.equal(r.accepted, false, JSON.stringify(b).slice(0, 80));
    assert.match(r.message, /^error:/);
  }
  const first = g.submit(good);
  assert.equal(first.accepted, false, 'correction round still available');
  assert.match(first.message, /contradicted/);
});

test('I2: a claim whose check throws is kept as not checkable', () => {
  const g = new SubmitGate(ctx);
  const boom = new Proxy({}, { get: () => { throw new Error('boom'); } });
  const r = report(vio);
  r.claims.push({ statement: 'odd', assertion: boom as never });
  assert.equal(g.submit(r).accepted, true);
  assert.equal(g.final!.claims[1].verdict.status, 'unverifiable');
});
