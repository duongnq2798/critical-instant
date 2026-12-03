// The Home hero's scene: the critical instant of the real QNX 8.0 regression capture against its baseline,
// computed by the engine at build time so the page can draw it without parsing the trace.
//   node apps/web/scripts/hero-scene.ts
import { gunzipSync } from 'node:zlib';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { analyzeTrace, criticalInstant, parseTraceText } from '../../../packages/trace-engine/src/index.ts';
import type { InstantScene } from '../../../packages/trace-engine/src/index.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');
const OUT = resolve(HERE, '../public/scenes/qnx-regression.json');
const load = (f: string) => analyzeTrace(parseTraceText(gunzipSync(readFileSync(resolve(ROOT, 'examples/traces', f))).toString('utf8'))).model;

export function buildHeroScene(): InstantScene {
  const scene = criticalInstant(load('qnx80-vbox-regression.txt.gz'), { baseline: load('qnx80-vbox-baseline.txt.gz') });
  if (!scene) throw new Error('the regression capture has no critical instant');
  return scene;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(buildHeroScene()));
  console.log(`hero scene -> ${OUT}`);
}
