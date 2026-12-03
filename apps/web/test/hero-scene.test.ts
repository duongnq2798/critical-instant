import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { buildHeroScene } from '../scripts/hero-scene.ts';

const file = new URL('../public/scenes/qnx-regression.json', import.meta.url);

test('the committed hero scene is what the engine computes today', () => {
  const committed = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(committed, JSON.parse(JSON.stringify(buildHeroScene())), 'stale: run node apps/web/scripts/hero-scene.ts');
});

test('the hero scene stays within its 25 kB gzip budget', () => {
  const kb = gzipSync(readFileSync(file)).length / 1024;
  assert.ok(kb <= 25, `${kb.toFixed(1)} kB gzip`);
});
