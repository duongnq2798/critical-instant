import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseLiveBudgets, LiveParseError } from '../src/index.ts';

const fixture = (f: string) => readFileSync(new URL(`../../../examples/live/${f}`, import.meta.url), 'utf8');

test('parses /dev/instant output captured from instant-rm on QNX 8.0', () => {
  const r = parseLiveBudgets(fixture('qnx80-vbox-regression.txt'));
  assert.equal(r.path, '/dev/instant');
  assert.equal(r.serverPid, 1785881);
  assert.equal(r.uptimeS, 3.0);
  assert.equal(r.window, 1024);
  assert.equal(r.rejectedLines, 1);
  assert.deepEqual(r.spans, [
    { span: 'control_cycle', budgetUs: 400, count: 3001, misses: 291, missPct: 9.7, lastUs: 374.1, p99Us: 904.1, maxUs: 3584.2, pid: 1916956 },
  ]);
});

test('an empty server (no spans yet) parses to no rows', () => {
  const r = parseLiveBudgets(`# Critical Instant live budgets: /dev/instant (instant-rm pid 7, up 1.0 s, p99 over the last 1024 samples)
# span                   budget_us     count   misses   miss%    last_us     p99_us     max_us      pid
# rejected_lines 0
`);
  assert.equal(r.spans.length, 0);
  assert.equal(r.rejectedLines, 0);
});

test('text that is not /dev/instant output is refused with a clear error', () => {
  assert.throws(() => parseLiveBudgets('hello\n'), LiveParseError);
  assert.throws(() => parseLiveBudgets(fixture('qnx80-vbox-regression.txt').replace('3001', 'many')), /line 3/);
});

test('parses the 80-column layout (instant-rm 2026-12-01 and later)', () => {
  const r = parseLiveBudgets(fixture('qnx80-vbox-80col.txt'));
  assert.equal(r.path, '/dev/instant');
  assert.equal(r.serverPid, 2568217);
  assert.equal(r.uptimeS, 3.0);
  assert.equal(r.window, 1024);
  assert.deepEqual(r.spans, [
    { span: 'control_cycle', budgetUs: 400, count: 2001, misses: 43, missPct: 2.15, lastUs: 305.6, p99Us: 434.3, maxUs: 4062.2, pid: 2580508 },
  ]);
});
