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
  assert.match(t, /\[CONTRADICTED\] bad \(trace says 0 ns\)/);
  assert.match(t, /synthetic/);
});

test('a run without a report says so', () => {
  assert.match(renderRunText({ ...run, report: null, stopReason: 'tool_limit' }), /No report \(tool_limit\)/);
});

test('counts stay plain numbers, durations get time units', () => {
  const c = { statement: 'n', assertion: { type: 'span_count' as const, span: 's', field: 'violations' as const, value: 1 }, verdict: { status: 'contradicted' as const, actual: 1500 } };
  const t = renderRunText({ ...run, report: { ...run.report!, claims: [c] } });
  assert.match(t, /trace says 1500\)/);
});

test('I3: summary and cause are labelled as not checked', () => {
  const t = renderRunText(run);
  assert.match(t, /Summary \(not checked\): S/);
  assert.match(t, /Cause \(not checked; preemption: 4106:1\): C/);
});
