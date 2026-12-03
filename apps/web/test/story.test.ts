import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { buildStory } from '../scripts/story-data.ts';
import { fmtMetric, landing, landingSentence, noiseBand, perHundred, placement, runOf } from '../src/storyModel.ts';
import type { StoryData } from '../src/storyModel.ts';

const file = new URL('../public/story/three-runs.json', import.meta.url);
const committed: StoryData = JSON.parse(readFileSync(file, 'utf8'));

test('the committed story data is what the engine computes today', () => {
  assert.deepEqual(committed, JSON.parse(JSON.stringify(buildStory())), 'stale: run node apps/web/scripts/story-data.ts');
});

test('the story data stays small (under 4 kB gzip)', () => {
  assert.ok(gzipSync(readFileSync(file)).length < 4096);
});

test('the four captures tell the story the evidence records', () => {
  const reg = runOf(committed, 'regression');
  assert.deepEqual(reg.ahead.map((a) => a.name).sort(), ['load1', 'load2', 'sensor']);
  assert.deepEqual(reg.ahead.filter((a) => a.isNew).map((a) => a.name).sort(), ['load1', 'load2']);
  for (const role of ['baseline', 'rerun', 'fix'] as const) assert.deepEqual(runOf(committed, role).ahead.map((a) => a.name), ['sensor'], role);
  // Another program can cut in too; it is kept, apart from the program's own threads.
  assert.deepEqual(runOf(committed, 'baseline').othersAhead.map((a) => a.name), ['devb-eide']);
  // The unchanged code fails the gate against itself on this VM: the honest ending must stay possible to tell.
  const rerun = committed.gates.find((g) => g.base === 'baseline' && g.cand === 'rerun')!;
  assert.equal(rerun.verdict, 'fail');
  assert.ok(rerun.regressions > 0);
});

test('placement against the noise band', () => {
  assert.equal(placement(1, [2, 3]), 'below');
  assert.equal(placement(2, [2, 3]), 'inside');
  assert.equal(placement(4, [2, 3]), 'above');
});

test('the band is the spread of the two unchanged runs, and the regression lands above it everywhere', () => {
  const [lo, hi] = noiseBand(committed, 'missRate');
  const b = runOf(committed, 'baseline');
  const r = runOf(committed, 'rerun');
  assert.equal(lo, Math.min(b.misses / b.runs, r.misses / r.runs));
  assert.equal(hi, Math.max(b.misses / b.runs, r.misses / r.runs));
  assert.equal(landing(committed, 'regression').above.length, 3);
  assert.equal(landingSentence(committed, 'regression'), 'The regression lands above the band on all 3 measures.');
});

test('the fix sentence names what is still above the band instead of rounding it away', () => {
  const l = landing(committed, 'fix');
  assert.deepEqual(l.above, ['missRate']);
  assert.equal(landingSentence(committed, 'fix'), 'The fix lands inside or below the band on 2 of 3 measures; the miss rate is still above it.');
});

test('formatting', () => {
  assert.equal(fmtMetric(266 / 2570, 'pct'), '10.4 %');
  assert.equal(fmtMetric(29_768_600, 'ms'), '29.8 ms');
  assert.equal(fmtMetric(2_800_206, 'us'), '2,800 µs');
  assert.equal(perHundred({ ...runOf(committed, 'baseline'), misses: 7, runs: 100 }), 7);
});
