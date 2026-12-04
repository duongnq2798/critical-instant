// Prepares the data for the in-browser build (VITE_STATIC=1): the bundled traces, their analyses
// computed by the same engine, and the recorded investigations. Output: apps/web/static-data/,
// used as Vite's publicDir for that build.
//   node apps/web/scripts/static-data.ts
import { gzipSync, gunzipSync } from 'node:zlib';
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeTrace, parseTraceText, simulate, SCENARIOS } from '../../../packages/trace-engine/src/index.ts';
import type { Provenance } from '../../../packages/trace-engine/src/index.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');
const OUT = resolve(HERE, '../static-data');

rmSync(OUT, { recursive: true, force: true });
cpSync(resolve(HERE, '../public'), OUT, { recursive: true });
mkdirSync(join(OUT, 'data'), { recursive: true });

const items: unknown[] = [];
function add(id: string, name: string, createdAt: string, text: string, provenance?: Provenance) {
  const parsed = parseTraceText(text, { provenance });
  const { analysis } = analyzeTrace(parsed);
  writeFileSync(join(OUT, 'data', `${id}.txt.gz`), gzipSync(text, { level: 9 }));
  items.push({ id, name, provenance: parsed.provenance, createdAt, bytes: Buffer.byteLength(text), analysis });
}

// Same set and order as the API server's seedSamples(): synthetic first, real captures newest.
Object.entries(SCENARIOS).forEach(([key, spec], i) => add(`sample-${key}`, `Synthetic · ${key}`, `2026-11-29T00:00:0${i}.000Z`, simulate(spec), 'synthetic'));
add('qnx-baseline', 'QNX 8.0 capture · baseline', '2026-11-30T00:00:00.000Z', gunzipSync(readFileSync(join(ROOT, 'examples/traces/qnx80-vbox-baseline.txt.gz'))).toString('utf8'));
add('qnx-regression', 'QNX 8.0 capture · regression', '2026-11-30T00:00:01.000Z', gunzipSync(readFileSync(join(ROOT, 'examples/traces/qnx80-vbox-regression.txt.gz'))).toString('utf8'));
add('qnx-baseline-rerun', 'QNX 8.0 capture · baseline re-run', '2026-12-03T00:00:00.000Z', gunzipSync(readFileSync(join(ROOT, 'examples/traces/qnx80-vbox-baseline-rerun.txt.gz'))).toString('utf8'));
add('qnx-fix', 'QNX 8.0 capture · fix', '2026-12-03T00:00:01.000Z', gunzipSync(readFileSync(join(ROOT, 'examples/traces/qnx80-vbox-fix.txt.gz'))).toString('utf8'));
writeFileSync(join(OUT, 'data', 'index.json'), JSON.stringify(items));

const runs = readdirSync(join(ROOT, 'examples/investigations'))
  .filter((f) => f.endsWith('.json'))
  .map((f) => JSON.parse(readFileSync(join(ROOT, 'examples/investigations', f), 'utf8')))
  // newest first, as the API lists them, so the Investigate view opens the latest run of a trace
  .sort((p, q) => String(q.startedAt).localeCompare(String(p.startedAt)));
writeFileSync(join(OUT, 'data', 'investigations.json'), JSON.stringify(runs));

console.log(`static-data: ${items.length} traces, ${runs.length} recorded investigations -> ${OUT}`);
