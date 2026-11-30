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
