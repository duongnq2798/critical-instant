import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { verdict } from '../src/components/verdict.ts';
import type { InstantScene } from '../../../packages/trace-engine/src/instant.ts';

const hero: InstantScene = JSON.parse(readFileSync(new URL('../public/scenes/qnx-regression.json', import.meta.url), 'utf8'));

test('the hero verdict says who went ahead of control, in plain words, from the scene', () => {
  const v = verdict(hero)!;
  assert.equal(v.victim, 'control');
  assert.equal(v.budgetNs, hero.span.budgetNs);
  assert.equal(v.waitedNs, hero.readyNs);
  assert.deepEqual(v.ahead.map((a) => a.name).sort(), ['load1', 'load2', 'sensor']);
  assert.deepEqual(v.ahead.filter((a) => a.isNew).map((a) => a.name).sort(), ['load1', 'load2']);
  assert.equal(
    v.text,
    'The control loop must finish within 400 µs. In its worst fully observed miss it waited 2.1 ms for a free CPU, 5.3 times its deadline, while sensor and two threads that are new in this build, load1 and load2, went ahead of it.',
  );
});

test('no verdict for a scene without a budget, so the page keeps its general copy', () => {
  assert.equal(verdict({ ...hero, span: { ...hero.span, budgetNs: null } }), null);
});

test('kernel and idle threads never count as going ahead', () => {
  const v = verdict(hero)!;
  for (const a of v.ahead) {
    const t = hero.threads.find((x) => x.key === a.key)!;
    assert.equal(t.kernel, false);
    assert.equal(t.idle, false);
  }
});
