import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { healthNote, HEALTH_RULE } from '../src/components/healthNote.ts';import { analyzeTrace, parseTraceText, healthPenalty } from '../../../packages/trace-engine/src/index.ts';

const f = (severity: 'critical' | 'warning' | 'info') => ({ severity });

test('the rule sentence uses the engine penalties', () => {
  assert.equal(HEALTH_RULE, 'Start at 100 and lose 25 points per critical finding, 8 per warning and 2 per info, never below 0.');
});

test('a score above the floor shows its arithmetic', () => {
  assert.equal(healthNote([f('critical'), f('warning'), f('info')]), '100 minus 35 for 3 findings.');
  assert.equal(healthNote([f('info')], { name: 'demo', count: 1 }), '100 minus 2 for 1 finding. 1 of them is in demo.');
  assert.equal(healthNote([]), 'No findings, so nothing is subtracted.');
});

test('a score at the floor says why, and that it counts findings, not lateness', () => {
  const four = [f('critical'), f('critical'), f('critical'), f('critical')];
  assert.equal(healthNote(four, { name: 'instant-demo', count: 2 }), 'The 4 findings cost 100 points, so the score stops at 0. It counts findings, not how late work ran. 2 of them are in instant-demo.');
});

test('on the real baseline capture the score is 0 and the note explains the penalty the engine applied', () => {
  const text = gunzipSync(readFileSync(new URL('../../../examples/traces/qnx80-vbox-baseline.txt.gz', import.meta.url))).toString('utf8');
  const { analysis } = analyzeTrace(parseTraceText(text));
  assert.equal(analysis.healthScore, 0);
  const note = healthNote(analysis.findings);
  assert.match(note, new RegExp(`^The ${analysis.findings.length} findings cost ${healthPenalty(analysis.findings)} points, so the score stops at 0\\.`));
});
