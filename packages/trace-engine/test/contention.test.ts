import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { analyzeTrace, missContention, overview, parseTraceText, verifyAssertion } from '../src/index.ts';
import type { QueryContext } from '../src/index.ts';

const load = (f: string) => analyzeTrace(parseTraceText(gunzipSync(readFileSync(new URL(`../../../examples/traces/${f}`, import.meta.url))).toString('utf8')));
const reg = load('qnx80-vbox-regression.txt.gz');
const base = load('qnx80-vbox-baseline.txt.gz');
const ctx: QueryContext = { name: 'qnx-regression', ...reg, baseline: { name: 'qnx-baseline', ...base } };

// The regression capture ran two extra priority-55 load threads and a slower sensor server (-w 90).
// Across all fully observed misses, both causes must show up, and the load threads must be marked as new.
test('miss contention on the real QNX capture names both injected causes', () => {
  const mc = missContention(reg.model, 'control_cycle', base.model);
  assert.equal(mc.thread, '794651:3');
  assert.equal(mc.prio, 50);
  assert.equal(mc.missesExamined + mc.missesWithGaps, 416);
  assert.equal(mc.missesExamined, 407);
  const by = new Map(mc.contenders.map((c) => [c.label.replace(/\s*\[.*$/, ''), c]));
  const sensor = by.get('instant-demo/sensor')!;
  assert.equal(sensor.misses, 407);
  assert.equal(sensor.inBaseline, true);
  for (const name of ['instant-demo/load1', 'instant-demo/load2']) {
    const c = by.get(name)!;
    assert.ok(c, `${name} is a contender`);
    assert.equal(c.prio, 55);
    assert.equal(c.atOrAbovePrio, true);
    assert.equal(c.inBaseline, false, `${name} is not in the baseline`);
    assert.ok(c.ranNs > 10_000_000 && c.misses >= 40, `${name}: ${c.ranNs} ns in ${c.misses} misses`);
  }
  // The three busiest contenders are sensor and the two load threads.
  assert.deepEqual(mc.contenders.slice(0, 3).map((c) => c.key).sort(), ['794651:2', '794651:4', '794651:5']);
});

test('overview carries the top contenders, so the first tool call already shows the load threads', () => {
  const ov = overview(ctx);
  const keys = ov.missContention[0].contenders.map((c) => c.key);
  assert.ok(keys.includes('794651:4') && keys.includes('794651:5'), keys.join(','));
  assert.ok(ov.missContention[0].contenders.length <= 6);
});

test('miss_contention claims: exact numbers verified, wrong counts contradicted, unknown spans not checkable', () => {
  const row = missContention(reg.model, 'control_cycle').contenders.find((c) => c.key === '794651:5')!;
  const ok = verifyAssertion(ctx, { type: 'miss_contention', span: 'control_cycle', thread: 'instant-demo/load2', ns: row.ranNs, misses: row.misses });
  assert.equal(ok.status, 'verified', JSON.stringify(ok));
  assert.equal(verifyAssertion(ctx, { type: 'miss_contention', span: 'control_cycle', thread: '794651:5', ns: row.ranNs, misses: row.misses + 10 }).status, 'contradicted');
  assert.equal(verifyAssertion(ctx, { type: 'miss_contention', span: 'control_cycle', thread: '794651:5', ns: row.ranNs * 2, misses: row.misses }).status, 'contradicted');
  assert.equal(verifyAssertion(ctx, { type: 'miss_contention', span: 'nope', thread: '794651:5', ns: 1, misses: 1 }).status, 'unverifiable');
  // A thread that never ran during a miss: 0 ns in 0 misses is true.
  assert.equal(verifyAssertion(ctx, { type: 'miss_contention', span: 'control_cycle', thread: '794651:3', ns: 0, misses: 0 }).status, 'verified');
});

// The fix run (load threads at priority 45, below control's 50; sensor work back to 35 µs), captured on the same VM.
// The gate still fails on this VM (an unchanged baseline re-run fails too), but the injected cause is gone:
// in the fully observed misses, sensor is the only application thread at or above control's priority.
test('on the real fix capture, the load threads no longer compete with control', () => {
  const fix = load('qnx80-vbox-fix.txt.gz');
  const mc = missContention(fix.model, 'control_cycle', base.model);
  assert.equal(mc.prio, 50);
  assert.equal(mc.missesExamined, 235);
  const app = mc.contenders.filter((c) => c.atOrAbovePrio && !c.label.startsWith('procnto'));
  assert.deepEqual(app.map((c) => c.label.replace(/\s*\[.*$/, '')), ['instant-demo/sensor']);
  for (const c of mc.contenders.filter((c) => /instant-demo\/load/.test(c.label))) {
    assert.equal(c.prio, 45);
    assert.equal(c.atOrAbovePrio, false);
  }
  // The control thread waited for a CPU far less in its observed misses than in the regression run.
  const regReady = missContention(reg.model, 'control_cycle', base.model).readyNs;
  assert.ok(mc.readyNs < 0.5 * regReady, `${mc.readyNs} vs ${regReady}`);
});
